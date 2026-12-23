"""What a failed answer that is not JSON says: a proxy in front of the server
answers in its own words. The twin of plaid-client-js's errorBody.test.js."""

import pytest
import requests

from plaid_client.http import build_api_error


@pytest.mark.parametrize('body, reason, said', [
    (b'\n<html><title>413 Request Entity Too Large</title></html>', 'Request Entity Too Large',
     'Request Entity Too Large'),
    (b'Slow down.', 'Too Many Requests', 'Slow down.'),
    (b'', 'Unauthorized', 'Unauthorized'),
    (b'{"error": "Too big"}', 'Request Entity Too Large', 'Too big'),
])
def test_a_refusal_says_its_words_or_its_status(body, reason, said):
    resp = requests.Response()
    resp.status_code, resp.reason, resp._content = 413, reason, body
    err = build_api_error(resp, 'http://x/api', 'POST')
    assert err.status == 413
    assert str(err) == f'HTTP 413 {said} at http://x/api'
