// What kind of thing a name is, and how two names in one sentence relate. Word lists and shapes, no model.
import { fold } from './text.js';

const TOOLS = new Set('javascript typescript python rust golang java kotlin swift ruby php elixir scala node nodejs deno bun react nextjs vue nuxt svelte angular solid astro remix vite webpack rollup esbuild tailwind css html express fastify hono nestjs django flask fastapi rails laravel spring wordpress elementor woocommerce shopify stripe paypal postgres postgresql mysql mariadb sqlite redis mongodb dynamodb cassandra elasticsearch opensearch clickhouse kafka rabbitmq nats supabase firebase prisma drizzle docker kubernetes helm terraform ansible nginx apache caddy cloudflare vercel netlify heroku railway render aws gcp azure s3 lambda github gitlab bitbucket jenkins circleci jest vitest playwright cypress pytest mocha eslint prettier biome npm pnpm yarn pip poetry uv cargo gradle maven openai anthropic claude chatgpt gemini ollama llama mistral langchain langgraph crewai mcp graphql grpc rest oauth jwt webpack babel figma canva slack discord telegram whatsapp notion jira linear trello asana sentry datadog grafana prometheus unity unreal godot blender linux ubuntu debian windows macos android ios chrome firefox safari vscode cursor vim neovim zed hostinger zoho aramex dhl fedex tabby tamara inngest resend pgbouncer outlook gmail excel word sheets airtable twilio sendgrid mailgun postmark algolia meilisearch pinecone qdrant weaviate neo4j duckdb snowflake bigquery databricks airflow temporal celery sidekiq storybook chromatic sketch framer webflow contentful sanity strapi auth0 clerk okta keycloak pulumi vagrant podman wasm webgl threejs pytorch tensorflow pandas numpy tesseract ffmpeg vitepress docusaurus'.split(' '));
const PLACES = new Set('dubai sharjah ajman london paris berlin madrid rome amsterdam dublin lisbon vienna zurich stockholm oslo copenhagen helsinki warsaw prague budapest athens istanbul cairo riyadh jeddah doha kuwait manama muscat beirut amman mumbai delhi bengaluru bangalore kochi chennai hyderabad kolkata pune karachi lahore dhaka colombo singapore jakarta manila bangkok hanoi tokyo osaka seoul beijing shanghai shenzhen taipei sydney melbourne auckland toronto vancouver montreal boston chicago seattle austin denver miami atlanta dallas houston nairobi lagos accra johannesburg uae india germany france spain italy portugal japan china korea brazil mexico canada australia england scotland ireland egypt turkey kenya nigeria'.split(' '));
const PLACE2 = /^(?:abu dhabi|new york|san francisco|los angeles|hong kong|cape town|saudi arabia|united kingdom|united states|south africa|sri lanka|downtown dubai|jebel ali|business bay|ras al khaimah)$/;
const ORG = /\b(?:inc|llc|ltd|llp|gmbh|corp|company|group|studio|agency|bank|university|school|labs?|foundation|solutions|ventures|partners|port|marine|media|digital|tech|technologies|systems|trading|consulting|store|shop|house|works|services|agency|club|hotel|clinic)$/;
const LANGS = /^(?:arabic|english|french|german|spanish|hindi|malayalam|urdu|tamil|russian|chinese|japanese|korean|italian|portuguese|dutch|turkish|persian|hebrew)$/;
export const TYPES = ['person', 'tool', 'file', 'code', 'place', 'group', 'issue', 'thing'];

export function kindOf(name, custom = {}) {
  const k = fold(name);
  for (const [type, words] of Object.entries(custom)) if (words.some((w) => fold(w) === k)) return type;
  if (/^#\d+$/.test(name)) return 'issue';
  if (/^@/.test(name)) return 'person';
  if (/^[A-Z][\w-]*\.(?:js|io|ai|dev|app|sh|so|co|com|net)$/.test(name)) return 'tool';
  if (/^[A-Z]{2,6}-\d+$/.test(name)) return 'issue';
  if (/\//.test(name) || /^\.\w+rc$/.test(name) || /\.(?:js|ts|tsx|jsx|mjs|py|go|rs|rb|java|php|css|html|json|ya?ml|toml|md|sql|sh)$/i.test(name)) return 'file';
  if (TOOLS.has(k.replace(/[ .-]/g, '')) || TOOLS.has(k)) return 'tool';
  if (PLACES.has(k) || PLACE2.test(k)) return 'place';
  if (ORG.test(k)) return 'group';
  if (LANGS.test(k)) return 'thing';
  if (/[a-z][A-Z]|_|^`|\(\)$/.test(name)) return 'code';
  if (/^\p{Lu}[\p{Ll}\p{M}]+(?: \p{Lu}[\p{Ll}\p{M}]+){0,2}$/u.test(name)) return 'person';
  return 'thing';
}
// "Mira", "Checkout" and "Tuesday" share a shape. A lone capital word is only called a person when a sentence treats it as one.
const ACTS = '(?:said|says|told|asked|asks|wants?|likes?|prefers?|decided|decides|thinks|works?|joined|left|owns|leads|manages|reviewed|reviews|wrote|fixed|approved|answers|lives|moved|meets?|has the|has asked|is (?:the|a|our) (?:lead|manager|owner|designer|developer|engineer|client|customer|partner|founder|ceo|cto))';
export const actsLikePerson = (name, text) => !['tool', 'place', 'group'].includes(kindOf(name)) && new RegExp(`(?:\\b(?:ask|tell|asked|told|met) ${esc(name)}(?!\\w))|(?:\\b${esc(name)}(?:'s)? ${ACTS}\\b)|\\b(?:mr|mrs|ms|dr)\\.? ${esc(name)}`, 'iu').test(text);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const VERBS = [
  ['uses', /\b(?:uses?|using|used|relies on|built (?:with|on|in)|written in|powered by)\b/i], ['depends on', /\b(?:depends? on|needs?|requires?)\b/i], ['runs on', /\b(?:runs? on|running on|hosted on|deployed (?:to|on)|served by)\b/i],
  ['replaced', /\b(?:replaced|replaces|instead of|moved .{0,40}from|switch(?:ed)? .{0,40}from)\b/i], ['moved to', /\b(?:moved .{0,40}to|migrated .{0,40}to|switch(?:ed)? .{0,40}to)\b/i], ['works with', /\b(?:works? (?:with|at|for)|reports? to|joined|partner)\b/i],
  ['owns', /\b(?:owns?|owned by|maintains?|leads?|manages?|responsible for)\b/i], ['is in', /\b(?:lives? in|located in|based in|is in|inside|part of)\b/i], ['calls', /\b(?:calls?|sends? .{0,30}to|triggers?|reads? from|writes? to|connects? to)\b/i], ['broke', /\b(?:broke|breaks|crash(?:ed|es)?|caused by|fail(?:s|ed) .{0,20}because)\b/i],
];
/** [{ a, b, how }] for names that sit in one sentence with a known verb between them. Also reads "type [[Name]]" links. */
export function relations(text, names) {
  const out = [];
  const at = names.map((n) => [text.indexOf(n), n]).filter(([i]) => i >= 0).sort((a, b) => a[0] - b[0]);
  for (let i = 0; i + 1 < at.length && i < 12; i++) {
    const [p, a] = at[i], [q, b] = at[i + 1];
    const gap = text.slice(p + a.length, q);
    if (q <= p + a.length || gap.length > 80 || /[.!?\n]/.test(gap)) continue;
    const v = VERBS.find(([, re]) => re.test(gap));
    if (v) out.push({ a, b, how: v[0] });
  }
  return out;
}
export const wikilinks = (text) => [...text.matchAll(/(?:^|[\s(-])(?:([a-z][a-z ]{1,24}) )?\[\[([^\]\n|]{1,80})(?:\|[^\]\n]{0,80})?\]\]/g)].map((m) => ({ how: m[1]?.trim(), to: m[2].trim() }));
