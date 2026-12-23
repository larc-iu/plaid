// One part of `markText` (SafeMarkdown) as a node. A link inside a link is not HTML, so
// there it is a span.
export const partNode = ({ text, parts, className, title, href, name, own }, inLink) => {
  if (!className && !own) return text;
  const el = document.createElement(own ? 'bdi' : href && !inLink ? 'a' : 'span');
  if (className) el.className = className;
  if (title) el.title = title;
  if (name) el.dataset.part = name;
  if (href && !inLink) el.href = href;
  else if (name) el.tabIndex = 0;
  el.append(...(parts ? parts.map((p) => partNode(p, true)) : [text]));
  return el;
};
