# MCP CI test step (prepared patch)

`.github/workflows/mcp-ci.yml` currently installs dependencies and builds the
MCP server, but never runs `mcp-server` tests (`pnpm test`). The agent token
used for this change has no `workflow` scope, so this patch could not be
pushed with the rest of the accounts-completion PR. Apply it with an account
that can edit workflows:

```diff
       - name: Build TypeScript
         run: pnpm run build
         working-directory: mcp-server
+
+      - name: Run MCP server tests
+        run: pnpm test
+        working-directory: mcp-server
```

`tsx` is already a devDependency of `mcp-server`, so no install change is
needed. Delete this file once the step lands in the workflow.
