# Ask from Claude

FrondSight is an MCP server, so Claude can run the same reports as the dashboard and answer questions such as "why do trials from Google stop after the first call?"

Create a read key under **Settings → Claude**, then:

```bash
claude mcp add --transport http frondsight https://analytics.example.com/api/mcp --header "Authorization: Bearer fs_read_…"
```

Any MCP client that can send a header works the same way. Clients that only support sign-in with OAuth do not work yet.

A read key can run reports for one site. It cannot send, change or delete anything.

## The same reports over HTTP

```bash
curl "https://analytics.example.com/api/v1/reports/get_breakdown?by=channel&filter.country=SE" -H "authorization: Bearer fs_read_…"
```

An unknown name answers with the list of reports and what each of them does.
