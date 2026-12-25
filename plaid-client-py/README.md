# larc-plaid-client

The Python client for the [Plaid](https://larc-iu.github.io/plaid/) annotation API.
It needs Python 3.11 or later and is imported as `plaid_client`.

```sh
pip install --pre larc-plaid-client
```

```python
from plaid_client import PlaidClient

client = PlaidClient.login("http://localhost:8080", "user@example.com", "password")
print(client.projects.list())
```

A script or a service signs in with an API token instead, made on the profile page of any Plaid app: `PlaidClient("http://localhost:8080", token)`.

## Documentation

- [Manual](https://larc-iu.github.io/plaid/manual.html), which covers the API and its concepts.
- [API reference](https://larc-iu.github.io/plaid/api-py.html) for this client.
