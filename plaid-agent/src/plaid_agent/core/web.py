"""Looking things up outside the project: search, and reading a page.

Everything else the assistant reads is the user's own project. This is the one
place where text from strangers enters the turn, so the rules around it are
tighter than anywhere else in the service:

- The operator opts in. Without ``--web-search`` and a key the two tools are
  not offered to the model at all, and the prompt never mentions them.
- ``read_url`` only opens a URL that this turn's search returned or that the
  user pasted into the chat. The model cannot go somewhere nobody suggested.
- A fetch is guarded against being pointed back at the operator's own network
  (see :func:`check_url`). The service usually runs beside the Plaid server,
  so an arbitrary fetch would otherwise be a request-forgery primitive.
- What comes back is fenced and labelled as untrusted, and the workspace
  refuses to plan a change in a turn that read the web (see ``Workspace``).

HTML is reduced to its text with the standard library rather than a
readability package: the result feeds a model, which copes with a nav menu at
the top.

Most linguistics references are PDFs, often behind a DOI that leads to a
repository's landing page. A PDF is fetched whole and handed back as bytes for
:mod:`.pdftext` to read. A landing page that names its PDF the way scholarly
indexers read it (``citation_pdf_url``) is followed to the PDF, and any other
page's links to PDFs are listed after its text and may be opened next.
"""

import ipaddress
import re
import socket
import time
from dataclasses import dataclass, field
from html.parser import HTMLParser
from typing import Callable, List, Optional, Set
from urllib.parse import urlsplit, urlunsplit

import httpx

SEARCH_TIMEOUT_S = 20
FETCH_TIMEOUT_S = 20
MAX_REDIRECTS = 5
# What a fetched site sees. One name for every app's assistant: a site that
# blocks or welcomes it is deciding about the same fetcher either way.
USER_AGENT = 'plaid-agent'
MAX_BODY_BYTES = 2_000_000   # read this much of a page, then extract and truncate
# The largest PDF fetched. A born-digital grammar of several hundred pages is
# tens of megabytes with its fonts and figures, and a scan is more, which has
# no text to read anyway.
MAX_PDF_BYTES = 100_000_000
# The longest a PDF's download may take, in seconds. FETCH_TIMEOUT_S bounds
# each wait for bytes, so without this a server sending a trickle could hold
# the turn for as long as it liked.
PDF_DOWNLOAD_S = 120
MAX_RESULTS = 10
READABLE_TYPES = ('text/html', 'text/plain', 'application/xhtml+xml')
PDF_TYPES = ('application/pdf', 'application/x-pdf')
# Types a server gives a file it does not describe, which may be a PDF.
UNDESCRIBED_TYPES = ('', 'application/octet-stream', 'binary/octet-stream', 'application/download',
                     'application/force-download')
# The PDF links listed after a page's text.
MAX_PDF_LINKS = 10
URL_RE = re.compile(r'https?://[^\s<>"\'`\])}]+', re.I)


class WebError(Exception):
    """A lookup that failed in a way the model should read and act on."""


@dataclass
class Page:
    """What a fetch brought back. ``pdf`` holds a PDF's bytes, and then
    ``text`` is empty and ``filename`` is the name the server gave the file.
    ``via`` is the landing page a PDF was reached from, as ``(url, title)``.
    ``links`` are the PDFs an HTML page links to, and ``note`` what the fetch
    has to say beside the text (cut short, a PDF it names that failed)."""
    url: str
    title: str = ''
    text: str = ''
    pdf: Optional[bytes] = None
    filename: str = ''
    via: Optional[tuple] = None
    links: List[str] = field(default_factory=list)
    note: str = ''


@dataclass
class WebConfig:
    backend: str
    api_key: str = ''
    #: Where a self-hosted provider lives. Deliberately exempt from the fetch
    #: guard: the operator named it, and it is normally on their own network.
    api_base: str = ''
    #: Hosts a fetch must never reach, on top of every private address. The
    #: service is given its own Plaid URL, which may well be a public one.
    deny_hosts: tuple = ()


# --- where a fetch may go -------------------------------------------------------

def _addresses(host: str, quiet: bool = False) -> List[ipaddress._BaseAddress]:
    """Every address a host resolves to. ``quiet`` returns [] instead of
    raising, for a host whose failure to resolve is not the caller's subject."""
    try:
        infos = socket.getaddrinfo(host, None)
    except socket.gaierror as e:
        if quiet:
            return []
        raise WebError(f'"{host}" does not resolve ({e.strerror or e}).')
    return [ipaddress.ip_address(i[4][0]) for i in infos]


def check_url(url: str, cfg: WebConfig) -> str:
    """The URL to fetch, or raise. Rejects anything that is not plain http(s)
    and anything that resolves onto the machine or network the service runs
    on: loopback, private ranges, link-local (which includes the cloud
    metadata endpoint), and the operator's own Plaid server."""
    parts = urlsplit((url or '').strip())
    if parts.scheme.lower() not in ('http', 'https'):
        raise WebError(f'Only http and https URLs can be read, not "{parts.scheme or url}".')
    host = (parts.hostname or '').lower()
    if not host:
        raise WebError(f'"{url}" has no host.')
    denied = {h.lower() for h in cfg.deny_hosts}
    # A denied host reached by its IP, or by another name for it, is the same
    # host: compare what the names RESOLVE to as well as the names themselves.
    denied_ips = {ip for h in denied for ip in _addresses(h, quiet=True)}
    if host in denied or (denied_ips and set(_addresses(host)) & denied_ips):
        raise WebError(f'"{host}" is this Plaid server; there is nothing to read there. '
                       'Use the project tools for project data.')
    for ip in _addresses(host):
        if ip.is_multicast or not ip.is_global:
            raise WebError(f'"{host}" resolves to {ip}, an address inside the network this service '
                           'runs on. Only public web pages can be read.')
    return urlunsplit((parts.scheme.lower(), parts.netloc, parts.path, parts.query, ''))


def _peer_is_public(response) -> Optional[str]:
    """The address this response actually came from, when it is NOT a public
    one, else None.

    `check_url` resolves the host itself and httpx resolves it again, so a
    record with a short TTL can answer publicly for the first lookup and with
    a loopback or RFC1918 address for the second. Checking the connection we
    actually got closes that window at the only moment it matters: before the
    body is read and handed back.
    """
    try:
        stream = response.extensions.get('network_stream')
        sock = stream.get_extra_info('socket') if stream else None
        peer = sock.getpeername() if sock else None
        ip = ipaddress.ip_address(peer[0]) if peer else None
    except Exception:  # noqa: BLE001 - no peer to check is not a failure to report
        return None
    if ip is None or (ip.is_global and not ip.is_multicast):
        return None
    return str(ip)


def canonical(url: str) -> str:
    """A URL reduced to what makes it the same page, for deciding whether one
    was offered: scheme and host lowercased, fragment dropped."""
    p = urlsplit((url or '').strip())
    return urlunsplit((p.scheme.lower(), (p.netloc or '').lower(), p.path.rstrip('/'), p.query, ''))


def urls_in(text: str) -> List[str]:
    """Every http(s) URL written in a piece of text, trailing punctuation
    trimmed (a URL at the end of a sentence keeps its period otherwise)."""
    return [m.group(0).rstrip('.,;:!?') for m in URL_RE.finditer(text or '')]


# --- reading a page --------------------------------------------------------------

class _Text(HTMLParser):
    """HTML to something a model can read: the title, then the text, with the
    furniture (scripts, navigation, buttons) left out and blocks kept apart.
    A form is read: some sites hold the whole page in one."""

    SKIP = {'script', 'style', 'noscript', 'nav', 'header', 'footer', 'aside',
            'svg', 'template', 'iframe', 'button', 'select'}
    BREAK = {'p', 'br', 'div', 'section', 'article', 'li', 'tr', 'td', 'th', 'blockquote',
             'pre', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'figcaption', 'dt', 'dd'}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.title = ''
        self._in_title = False
        self._skip = 0
        self._out: List[str] = []

    def handle_starttag(self, tag, attrs):
        if tag in self.SKIP:
            self._skip += 1
        elif tag == 'title':
            self._in_title = True
        elif tag in self.BREAK:
            self._out.append('\n')

    def handle_endtag(self, tag):
        if tag in self.SKIP:
            self._skip = max(0, self._skip - 1)
        elif tag == 'title':
            self._in_title = False
        elif tag in self.BREAK:
            self._out.append('\n')

    def handle_data(self, data):
        if self._in_title:
            self.title += data
        elif not self._skip:
            self._out.append(data)

    def text(self) -> str:
        joined = ''.join(self._out)
        lines = [re.sub(r'[ \t\xa0]+', ' ', ln).strip() for ln in joined.split('\n')]
        return re.sub(r'\n{3,}', '\n\n', '\n'.join(ln for ln in lines if ln))


def extract(html: str) -> tuple:
    """-> (title, text) from an HTML document."""
    p = _Text()
    try:
        p.feed(html)
        p.close()
    except Exception:  # noqa: BLE001 - a malformed page still yields whatever parsed
        pass
    return re.sub(r'\s+', ' ', p.title).strip(), p.text()


class _Links(HTMLParser):
    """A page's ``citation_pdf_url`` and the links on it that end in .pdf."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.citation_pdf = ''
        self.pdfs: List[str] = []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == 'meta' and (a.get('name') or '').lower() == 'citation_pdf_url' and not self.citation_pdf:
            self.citation_pdf = (a.get('content') or '').strip()
        elif tag == 'a':
            href = (a.get('href') or '').strip()
            if urlsplit(href).path.lower().endswith('.pdf'):
                self.pdfs.append(href)


def pdf_links(html: str, base: str) -> tuple:
    """-> (the page's citation_pdf_url or '', [its links to PDFs]), each made
    absolute against ``base`` and only http(s)."""
    p = _Links()
    try:
        p.feed(html)
        p.close()
    except Exception:  # noqa: BLE001 - a malformed page still yields whatever parsed
        pass

    def absolute(href):
        try:
            u = str(httpx.URL(base).join(href))
        except Exception:  # noqa: BLE001 - a link that is not one is no link
            return ''
        return u if urlsplit(u).scheme in ('http', 'https') else ''

    links = []
    for href in p.pdfs:
        u = absolute(href)
        if u and u not in links:
            links.append(u)
    return (absolute(p.citation_pdf) if p.citation_pdf else ''), links[:MAX_PDF_LINKS]


_META_CHARSET_RE = re.compile(rb'<meta\b[^>]*?\bcharset\s*=\s*["\']?\s*([\w.:-]+)', re.I)


def _decoded(body: bytes, response) -> str:
    """A page's bytes as text: by the character set its header names, else by
    the one its own first 1,024 bytes name in a meta tag, else UTF-8."""
    if response.charset_encoding is None and _content_type(response) != 'text/plain':
        named = _META_CHARSET_RE.search(body[:1024])
        name = named.group(1).decode('ascii', 'replace') if named else ''
        # A tag that could be read as ASCII is not in UTF-16, whatever it says.
        if name and not name.lower().startswith('utf-16'):
            try:
                return body.decode(name, errors='replace')
            except (LookupError, ValueError):  # not a text encoding Python knows
                pass
    return body.decode(response.encoding or 'utf-8', errors='replace')


def _content_type(response) -> str:
    return (response.headers.get('content-type') or '').split(';')[0].strip().lower()


_FILENAME_STAR_RE = re.compile(r"filename\*\s*=\s*([^']*)'[^']*'([^;]+)", re.I)
_FILENAME_RE = re.compile(r'filename\s*=\s*"?([^";]+)"?', re.I)


def pdf_name(response_headers, url: str) -> str:
    """The name to store a fetched PDF under: the one the server gives it,
    else the last part of its address, always ending in .pdf."""
    from urllib.parse import unquote
    disp = response_headers.get('content-disposition') or ''
    name = ''
    m = _FILENAME_STAR_RE.search(disp)
    if m:
        try:
            name = unquote(m.group(2).strip(), encoding=m.group(1) or 'utf-8')
        except LookupError:
            name = unquote(m.group(2).strip())
    if not name:
        m = _FILENAME_RE.search(disp)
        name = m.group(1).strip() if m else ''
    if not name:
        name = unquote(urlsplit(url).path.rstrip('/').rsplit('/', 1)[-1])
    name = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', ' ', name).strip(' .')[:120] or 'document'
    return name if name.lower().endswith('.pdf') else f'{name}.pdf'


def _read_pdf(r, seen: str) -> bytes:
    """A PDF's bytes, refused past the cap."""
    limit = f'{MAX_PDF_BYTES // 1_000_000} MB'
    try:
        declared = int(r.headers.get('content-length') or 0)
    except ValueError:
        declared = 0
    if declared > MAX_PDF_BYTES:
        raise WebError(f'{seen} is a PDF of {declared / 1_000_000:.0f} MB, over the {limit} this tool reads.')
    chunks, size = [], 0
    deadline = time.monotonic() + PDF_DOWNLOAD_S
    for chunk in r.iter_bytes():
        chunks.append(chunk)
        size += len(chunk)
        if size > MAX_PDF_BYTES:
            raise WebError(f'{seen} is a PDF over the {limit} this tool reads.')
        if time.monotonic() > deadline:
            raise WebError(f'{seen} is a PDF that took longer than {PDF_DOWNLOAD_S} seconds to download.')
    return b''.join(chunks)


def fetch(url: str, cfg: WebConfig, client=None, follow_pdf: bool = True) -> Page:
    """What one URL holds. Redirects are followed by hand so that every hop
    is checked, not just the one the model named. A landing page that names
    its PDF is followed to it unless ``follow_pdf`` is off."""
    seen = check_url(url, cfg)
    owned = client is None
    client = client or httpx.Client(timeout=FETCH_TIMEOUT_S, follow_redirects=False)
    try:
        for _ in range(MAX_REDIRECTS + 1):
            try:
                with client.stream('GET', seen, headers={'User-Agent': USER_AGENT}) as r:
                    if r.is_redirect:
                        target = r.headers.get('location')
                        if not target:
                            raise WebError(f'{seen} redirected without saying where.')
                        seen = check_url(str(httpx.URL(seen).join(target)), cfg)
                        continue
                    bad = _peer_is_public(r)
                    if bad:
                        raise WebError(f'{seen} connected to {bad}, an address inside the network '
                                       'this service runs on. Only public web pages can be read.')
                    if r.status_code >= 400:
                        raise WebError(f'{seen} answered {r.status_code}.')
                    kind = _content_type(r)
                    if kind in PDF_TYPES or (kind in UNDESCRIBED_TYPES
                                             and urlsplit(seen).path.lower().endswith('.pdf')):
                        data = _read_pdf(r, seen)
                        if not data.startswith(b'%PDF-') and b'%PDF-' not in data[:1024]:
                            raise WebError(f'{seen} says it is a PDF but is not one.')
                        return Page(seen, pdf=data, filename=pdf_name(r.headers, seen))
                    # A server that sends no type at all gets the check too:
                    # `kind and ...` skipped it for exactly the servers least
                    # likely to be well behaved, and their bytes went to the
                    # HTML parser on a guess.
                    if kind not in READABLE_TYPES:
                        raise WebError(f'{seen} is {kind or "of no stated type"}, and this tool reads '
                                       f'HTML, plain text and PDF only. '
                                       'Say so rather than guessing at what it contains.')
                    body = b''
                    capped = False
                    for chunk in r.iter_bytes():
                        body += chunk
                        if len(body) >= MAX_BODY_BYTES:
                            capped = True
                            break
                    text = _decoded(body, r)
            except (httpx.HTTPError, httpx.InvalidURL, ValueError) as e:  # or it redirects to what is no address
                raise WebError(f'{seen} could not be read: ' + (' '.join(str(e).split())[:200] or 'the request failed.'))
            # A page longer than the cap is cut mid-document, so say so rather
            # than let the model read a half page as a whole one.
            note = '\n\n[This page is longer than the tool reads; only the beginning was fetched.]' if capped else ''
            if kind == 'text/plain':
                return Page(seen, '', text.strip(), note=note.strip())
            title, out = extract(text)
            citation_pdf, links = pdf_links(text, seen)
            if citation_pdf and follow_pdf and canonical(citation_pdf) != canonical(seen):
                # A landing page that names its PDF: what the user wants is the
                # PDF. Where it cannot be had, the page is still worth reading,
                # with the reason beside it.
                try:
                    found = fetch(citation_pdf, cfg, client, follow_pdf=False)
                except WebError as e:
                    note += f'\n\n[This page names its PDF, {citation_pdf}, which could not be read: {e}]'
                else:
                    if found.pdf is not None:
                        found.via = (seen, title)
                        return found
            if not out.strip():
                raise WebError(f'{seen} has no readable text (it may be built entirely by scripts).')
            return Page(seen, title, out, links=links, note=note.strip())
        raise WebError(f'{url} redirected more than {MAX_REDIRECTS} times.')
    finally:
        if owned:
            client.close()


# --- searching --------------------------------------------------------------------

@dataclass
class Result:
    title: str
    url: str
    snippet: str


def _brave(query: str, limit: int, cfg: WebConfig, client) -> List[Result]:
    r = client.get('https://api.search.brave.com/res/v1/web/search',
                   params={'q': query, 'count': limit},
                   headers={'Accept': 'application/json', 'X-Subscription-Token': cfg.api_key})
    if r.status_code == 401 or r.status_code == 403:
        raise WebError('The search provider rejected the key (Brave).')
    r.raise_for_status()
    hits = ((r.json() or {}).get('web') or {}).get('results') or []
    return [Result(h.get('title') or '', h.get('url') or '', h.get('description') or '') for h in hits]


def _tavily(query: str, limit: int, cfg: WebConfig, client) -> List[Result]:
    r = client.post('https://api.tavily.com/search',
                    json={'query': query, 'max_results': limit},
                    headers={'Authorization': f'Bearer {cfg.api_key}'})
    if r.status_code in (401, 403):
        raise WebError('The search provider rejected the key (Tavily).')
    r.raise_for_status()
    hits = (r.json() or {}).get('results') or []
    return [Result(h.get('title') or '', h.get('url') or '', h.get('content') or '') for h in hits]


def _searxng(query: str, limit: int, cfg: WebConfig, client) -> List[Result]:
    r = client.get(cfg.api_base.rstrip('/') + '/search',
                   params={'q': query, 'format': 'json'},
                   headers={'Accept': 'application/json'})
    r.raise_for_status()
    try:
        payload = r.json()
    except ValueError:
        # The commonest way to get this wrong: SearXNG serves JSON only when
        # the instance is configured to, and otherwise hands back a web page.
        raise WebError(f'{cfg.api_base} did not answer with JSON. A SearXNG instance serves it only '
                       'when "json" is in search.formats in its settings.yml.')
    return [Result(h.get('title') or '', h.get('url') or '', h.get('content') or '')
            for h in (payload.get('results') or [])[:limit]]


@dataclass(frozen=True)
class Backend:
    """One search provider. What it needs to be usable lives here rather than
    in the service, so adding a provider is one entry and nothing else."""
    name: str
    search: Callable[..., List[Result]]
    #: Environment variable holding its key. Empty when it takes no key.
    env_key: str = ''
    #: Whether the operator must say where it lives (a self-hosted provider).
    needs_base: bool = False
    note: str = ''


BACKENDS = {b.name: b for b in [
    Backend('brave', _brave, env_key='BRAVE_SEARCH_API_KEY'),
    Backend('tavily', _tavily, env_key='TAVILY_API_KEY'),
    Backend('searxng', _searxng, needs_base=True,
            note='a SearXNG instance you run, with "json" in search.formats'),
]}


def search(query: str, limit: int, cfg: WebConfig, client=None) -> List[Result]:
    query = (query or '').strip()
    if not query:
        raise WebError('Give something to search for.')
    owned = client is None
    client = client or httpx.Client(timeout=SEARCH_TIMEOUT_S, follow_redirects=True)
    try:
        return BACKENDS[cfg.backend].search(query, max(1, min(limit, MAX_RESULTS)), cfg, client)
    except httpx.HTTPStatusError as e:
        raise WebError(f'The search provider answered {e.response.status_code}.')
    except httpx.HTTPError as e:
        raise WebError('The search provider could not be reached: '
               + (' '.join(str(e).split())[:200] or 'the request failed.'))
    finally:
        if owned:
            client.close()


# --- one turn's dealings with the web ---------------------------------------------

@dataclass
class WebSession:
    """The web tools' state for one request: the operator's configuration, and
    the URLs the model is allowed to open (what a search here returned, plus
    whatever the user pasted into the conversation)."""
    cfg: WebConfig
    offered: Set[str] = field(default_factory=set)
    #: True once anything from outside the project has entered this turn.
    read: bool = False

    def offer(self, urls) -> None:
        """Add these addresses to what may be opened. One that is no address
        (a host with full-width punctuation, a bracket that is no IPv6 one)
        is passed over: a message that holds one is still a message."""
        for u in urls:
            try:
                self.offered.add(canonical(u))
            except ValueError:
                continue

    def allowed(self, url: str) -> bool:
        try:
            return canonical(url) in self.offered
        except ValueError:  # no address at all
            return False

    def search(self, query: str, limit: int, client=None) -> List[Result]:
        results = search(query, limit, self.cfg, client)
        self.offer(r.url for r in results)
        self.read = True
        return results

    def fetch(self, url: str, client=None) -> Page:
        if not self.allowed(url):
            raise WebError('That URL has not come up in this turn. Only a page from a web_search '
                           'result of this turn, or one the user pasted, can be opened. Search for it '
                           '(again, if an earlier turn found it), or ask the user for the link.')
        out = fetch(url, self.cfg, client)
        self.read = True
        # A page's links to its PDFs are as good as the page: the model may
        # open one next.
        self.offer(out.links)
        return out


def session_for(cfg: WebConfig, transcript) -> WebSession:
    """A session for one request, already told which links the user shared. A
    link the user put in the conversation is one they chose to show the
    assistant, so it may be opened. Nothing else the model has not searched
    up itself may be."""
    s = WebSession(cfg)
    for m in transcript or []:
        if isinstance(m, dict) and m.get('role') == 'user':
            s.offer(urls_in(m.get('content') or ''))
    return s


def ping(cfg: WebConfig, query: str = 'linguistic annotation') -> int:
    """One real search, so a bad key or an unreachable provider is the
    operator's problem at startup rather than a user's mid-chat. -> hit count."""
    return len(search(query, 3, cfg))
