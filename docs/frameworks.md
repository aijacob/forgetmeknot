# Using it with agent frameworks

`memoryTools(memory, bank)` returns two tools, `remember` and `recall`, as `{ name, description, parameters, execute }`. `parameters` is JSON Schema. Most frameworks need only a small change of shape.

```js
import { Forgetmeknot, memoryTools } from 'forgetmeknot';
const tools = memoryTools(new Forgetmeknot(), 'my-app');
```

**Vercel AI SDK**

```js
import { jsonSchema, tool } from 'ai';
const set = Object.fromEntries(tools.map((t) => [t.name, tool({ description: t.description, inputSchema: jsonSchema(t.parameters), execute: t.execute })]));
```

**LangChain**

```js
import { tool } from '@langchain/core/tools';
const list = tools.map((t) => tool(t.execute, { name: t.name, description: t.description, schema: t.parameters }));
```

**OpenAI Agents SDK**

```js
import { tool } from '@openai/agents';
const list = tools.map((t) => tool({ name: t.name, description: t.description, parameters: t.parameters, strict: false, execute: t.execute }));
```

**Python: LangChain, CrewAI, OpenAI Agents SDK and others**

Start `knot app`, make a token with `knot token create --access write --bank my-app`, then:

```python
from forgetmeknot import Client
remember, recall = Client(token="fmk_...").tools("my-app")
```

Both are ordinary functions with type hints and docstrings, which is what those frameworks' tool decorators read.

These snippets follow each framework's documentation. They have not been run against every version.

**Anything that speaks MCP:** `knot install --print` shows the settings.

**Anything that lets you change the API address:** `knot proxy openai` or `knot proxy anthropic`.
