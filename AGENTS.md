# Notamify MCP server

## Tests

- Do not write new unit tests. A business scenario, meaning what a client of the server gets, gets an end-to-end test in `e2e/`. A change to no business scenario needs no new test.
- The only exceptions are the live API test, and critical logic that no end-to-end test can reach. Never remove an existing test of either kind.
- `README.md`, "Running Tests", says how to run both kinds.
