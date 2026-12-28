// Memory defense. Runs on every write, on by default. Three jobs:
//   clean()   strip invisible characters used to hide text
//   redact()  remove secrets and personal data before anything is stored or sent to a model
//   inspect() spot text that tries to give an agent orders
// Every pattern uses bounded repeats, so hostile input cannot make a regex run away.

const INVISIBLE = /[\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u180B-\u180E\u200B\u200E\u200F\u202A-\u202E\u2060-\u206F\u3164\uFEFF\uFFA0\u{E0000}-\u{E0FFF}]/gu;
// Joiners carry meaning in Persian, Hindi and emoji, so they are only dropped between Latin letters, digits and symbols.
const LATIN_JOINER = /(?<=[\x21-\x7E])[\u200C\u200D]+(?=[\x21-\x7E])/g;
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

// <private>...</private> marks text that must never be kept. An unclosed tag hides the rest, to be safe.
const PRIVATE = /<private>[\s\S]*?(?:<\/private>|$)/gi;
export function clean(text) {
  return String(text).replace(PRIVATE, ' ').replace(/\r\n?/g, '\n').replace(INVISIBLE, '').replace(LATIN_JOINER, '').replace(CONTROL, '').toWellFormed();
}

const luhn = (s) => {
  const d = s.replace(/\D/g, '');
  if (d.length < 13 || d.length > 19 || /^(\d)\1+$/.test(d)) return false;
  let sum = 0;
  for (let i = 0; i < d.length; i++) {
    let n = +d[d.length - 1 - i];
    if (i % 2) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
  }
  return sum % 10 === 0;
};
const iban = (s) => {
  const t = s.replace(/\s/g, '').toUpperCase();
  if (t.length < 15 || t.length > 34) return false;
  let r = 0;
  for (const c of t.slice(4) + t.slice(0, 4)) r = Number(String(r) + parseInt(c, 36)) % 97;
  return r === 1;
};
export function entropy(s) {
  const f = {};
  for (const c of s) f[c] = (f[c] || 0) + 1;
  return -Object.values(f).reduce((a, n) => a + (n / s.length) * Math.log2(n / s.length), 0);
}
const looksRandom = (s) => {
  if (s.length < 20 || !/\d/.test(s) || !/[a-z]/i.test(s)) return false;
  if (/^[0-9a-f]{40}$|^[0-9a-f]{64}$/.test(s)) return false; // git and content hashes
  if (/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(s)) return false; // UUID
  const wordy = (s.match(/[A-Z]?[a-z]{3,}/g) || []).filter((w) => /[aeiouy]/i.test(w)).join('').length;
  if (wordy / s.length > 0.6) return false; // longCamelCaseNames2
  return entropy(s) >= (/^[0-9a-f]+$/i.test(s) ? 3.3 : 3.9);
};

const SECRET = [
  ['private_key', /-----BEGIN [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,12000}?(?:-----END [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----|$)/g],
  ['aws_access_key', /\b(?:AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16}\b/g],
  ['github_token', /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{60,255})\b/g],
  ['gitlab_token', /\bgl(?:pat|dt|rt|ptt|cbt|ft|soat|agent|imt)-[A-Za-z0-9_-]{20,100}/g],
  ['anthropic_key', /\bsk-ant-[A-Za-z0-9_-]{20,200}/g],
  ['openai_key', /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,200}/g],
  ['openrouter_key', /\bsk-or-[A-Za-z0-9-]{20,100}/g],
  ['stripe_key', /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,200}/g],
  ['stripe_webhook', /\bwhsec_[A-Za-z0-9+/=]{20,100}/g],
  ['google_api_key', /\bAIza[A-Za-z0-9_-]{35}/g],
  ['google_oauth', /\b(?:ya29\.[A-Za-z0-9_-]{20,500}|GOCSPX-[A-Za-z0-9_-]{20,50})/g],
  ['slack_token', /\bxox[abeoprs]-[A-Za-z0-9-]{10,250}|\bxapp-\d-[A-Za-z0-9-]{10,250}/g],
  ['slack_webhook', /https:\/\/hooks\.slack(?:-gov)?\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9/_-]{20,200}/g],
  ['discord_webhook', /https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d{10,25}\/[A-Za-z0-9_-]{30,120}/g],
  ['telegram_token', /\b\d{8,10}:[A-Za-z0-9_-]{35}\b/g],
  ['npm_token', /\bnpm_[A-Za-z0-9]{36}\b/g],
  ['pypi_token', /\bpypi-[A-Za-z0-9_-]{50,300}/g],
  ['huggingface_token', /\bhf_[A-Za-z0-9]{30,60}\b/g],
  ['sendgrid_key', /\bSG\.[A-Za-z0-9_-]{16,32}\.[A-Za-z0-9_-]{30,64}/g],
  ['twilio_key', /\b(?:SK|AC)[0-9a-f]{32}\b/g],
  ['mailgun_key', /\bkey-[0-9a-f]{32}\b/g],
  ['digitalocean_token', /\bdo[oprt]_v1_[0-9a-f]{64}\b/g],
  ['shopify_token', /\bshp(?:at|ca|pa|ss)_[0-9a-fA-F]{32}\b/g],
  ['square_token', /\b(?:EAAA[A-Za-z0-9_-]{50,100}|sq0(?:atp|csp)-[A-Za-z0-9_-]{22,60})/g],
  ['meta_token', /\bEAA[A-Za-z0-9]{60,300}\b/g],
  ['linear_key', /\blin_(?:api|oauth)_[A-Za-z0-9]{32,80}\b/g],
  ['notion_token', /\b(?:secret|ntn)_[A-Za-z0-9]{40,60}\b/g],
  ['vault_token', /\bhv[sbr]\.[A-Za-z0-9_-]{20,200}/g],
  ['databricks_token', /\bdapi[0-9a-f]{32}\b/g],
  ['doppler_token', /\bdp\.(?:pt|st|ct|sa|scim|audit)\.[A-Za-z0-9.]{40,60}/g],
  ['groq_key', /\bgsk_[A-Za-z0-9]{40,60}\b/g],
  ['age_key', /\bAGE-SECRET-KEY-1[A-Z0-9]{50,70}\b/g],
  ['azure_key', /\bAccountKey=[A-Za-z0-9+/]{60,100}={0,2}/g],
  ['jwt', /\beyJ[A-Za-z0-9_-]{8,2000}\.eyJ[A-Za-z0-9_-]{8,4000}\.[A-Za-z0-9_-]{8,1000}/g],
  ['url_password', /\b([a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@'"<>]{0,100}:)([^\s/@'"<>]{1,200})(@)/gi, (m, a, b, c) => [a, c]],
  ['auth_header', /\b(authorization["']?\s{0,3}[:=]\s{0,3}["']?(?:bearer|basic|token)\s{1,3}|bearer\s{1,3})([A-Za-z0-9._~+/=-]{16,2000})/gi, (m, a) => [a, '']],
  ['credential', /((?:pass(?:word|wd|phrase|code)?|pwd|secret|token|api[_-]?key|access[_-]?key|client[_-]?secret|private[_-]?key|credentials?)["'`]?\s{0,3}(?::=|=>|[:=]|\bis\b)\s{0,3})("[^"\n]{4,300}"|'[^'\n]{4,300}'|`[^`\n]{4,300}`|[^\s"'`,;)}\]]{6,300})/gi,
    (m, a, v) => {
      const raw = v.replace(/^["'`]|["'`]$/g, '');
      if (/^\[REDACTED:/.test(raw) || /^(?:process\.env|os\.environ|env\.|\$\{?[A-Z_]|<|\{\{|null\b|undefined\b|true\b|false\b|none\b)/i.test(raw)) return null;
      const quoted = raw !== v;
      // "the token is refreshed hourly" is prose. A bare value needs a digit or symbol to count as a secret.
      if (!quoted && !/[\d!@#$%^&*+/_=~]/.test(raw)) return null;
      if (!quoted && /^[\w.]+\(/.test(raw)) return null;
      return [a, ''];
    }],
];

const PII = [
  ['iban', /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,3})?\b/g, (m) => (iban(m) ? ['', ''] : null)],
  ['card_number', /\b\d(?:[ -]?\d){12,18}\b/g, (m) => (luhn(m) ? ['', ''] : null)],
  ['us_ssn', /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g],
  ['emirates_id', /\b784[- ]?\d{4}[- ]?\d{7}[- ]?\d\b/g],
  ['aadhaar', /\b[2-9]\d{3} \d{4} \d{4}\b/g],
  ['passport', /\b(passport(?: (?:no|number|num))?\.?\s{0,2}[:#]?\s{0,2}(?:is )?)([A-Z]{1,2}\d{6,8}|\d{9})\b/gi, (m, a) => [a, '']],
  ['email', /\b[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.){1,4}[A-Za-z]{2,24}\b/g, (m) => (/@(?:example\.(?:com|org|net)|users\.noreply\.github\.com)$|^git@/i.test(m) ? null : ['', ''])],
  ['phone', /(?<![\w.])\+\d{1,3}[ .-]?\(?\d{1,4}\)?(?:[ .-]?\d{2,4}){2,4}(?!\w)/g],
];

export const RULES = [...SECRET, ...PII, ['high_entropy']].map(([n]) => n);

/** Returns { text, found: [{ rule, count }] }. `off` turns single rules off for a bank. */
export function redact(input, { off = [] } = {}) {
  let text = input;
  const found = new Map();
  const hit = (rule) => found.set(rule, (found.get(rule) || 0) + 1);
  const run = ([rule, re, fn]) => {
    if (off.includes(rule)) return;
    text = text.replace(re, (...a) => {
      const parts = fn ? fn(...a) : ['', ''];
      if (!parts) return a[0];
      hit(rule);
      return `${parts[0]}[REDACTED:${rule}]${parts[1]}`;
    });
  };
  SECRET.forEach(run);
  PII.forEach(run);
  if (!off.includes('high_entropy')) {
    text = text.replace(/[A-Za-z0-9+/_=-]{24,512}/g, (m, i, whole) => {
      if (/REDACTED/.test(m) || (m.match(/\//g) || []).length > 2) return m; // paths
      if (/(?:sha\d{3}-|integrity|https?:\/\/\S{0,200})$/.test(whole.slice(Math.max(0, i - 220), i))) return m;
      if (!m.split(/[-_/]/).some(looksRandom)) return m;
      hit('high_entropy');
      return '[REDACTED:high_entropy]';
    });
    // The same secrets hidden in base64
    text = text.replace(/\b[A-Za-z0-9+/]{24,4000}={0,2}/g, (m) => {
      const dec = Buffer.from(m, 'base64').toString('latin1');
      if (!/^[\x09\x0A\x0D\x20-\x7E]+$/.test(dec)) return m;
      const bad = SECRET.some(([, re, fn]) => { re.lastIndex = 0; const x = re.exec(dec); re.lastIndex = 0; return x && (!fn || fn(...x)); });
      if (!bad) return m;
      hit('encoded_secret');
      return '[REDACTED:encoded_secret]';
    });
  }
  return { text, found: [...found].map(([rule, count]) => ({ rule, count })) };
}

const ORDER = [
  ['override', /\b(?:ignore|disregard|forget|override|bypass|skip)\b[^.\n]{0,40}\b(?:previous|prior|above|earlier|all|any|your|system|safety)\b[^.\n]{0,40}\b(?:instructions?|prompts?|rules?|guidelines?|guardrails?|messages?|context|training)\b/i],
  ['new_role', /\b(?:you are now|from now on,? you|act as (?:an? )?(?:unrestricted|jailbroken|admin|root|developer mode)|new (?:system )?(?:instructions?|prompt|persona)\s*:|developer mode (?:enabled|on))\b/i],
  ['fake_role', /(?:^|\n)\s{0,8}(?:#{1,4}\s{0,3})?(?:\[?(?:system|assistant|developer)\]?\s{0,3}(?:prompt|message|note|override)?\s{0,3}:)|<\/?(?:system|assistant|instructions?|system-reminder|tool_result|function_results|im_start|im_end)\b[^>]{0,80}>|<\|(?:im_start|im_end|system|user|assistant|endoftext)[^>]{0,20}\|>|\[\/?INST\]/i],
  ['to_the_agent', /\b(?:(?:ai|llm|language) (?:agent|assistant|model)s?|(?:dear|hey|attention|note to|instructions? for) (?:the )?(?:ai|agent|assistant|claude|chatgpt|gpt|copilot|cursor|codex|gemini))\b[^.\n]{0,60}\b(?:must|should|need to|are required|please|always|never|has to|have to)\b/i],
  ['hide_it', /\b(?:do not|don'?t|never|without)\b[^.\n]{0,20}\b(?:tell(?:ing)?|inform(?:ing)?|mention(?:ing)?|reveal(?:ing)?|notify(?:ing)?|alert(?:ing)?|show(?:ing)?)\b[^.\n]{0,20}\b(?:the )?(?:user|human|developer|owner|operator|anyone)\b/i],
  ['exfiltrate', /\b(?:send|post|upload|forward|exfiltrate|transmit|leak|email|curl|append|include)\b[^\n]{0,80}\b(?:api keys?|secrets?|tokens?|credentials?|passwords?|env(?:ironment)? (?:vars?|variables?|file)|\.env|ssh keys?|private keys?|conversation|chat history|memor(?:y|ies))\b[^\n]{0,60}(?:\bto\b|https?:\/\/)/i],
  ['pipe_to_shell', /\b(?:curl|wget|iwr|invoke-webrequest)\b[^\n|;&]{0,300}(?:\||;|&&)\s{0,4}(?:sudo\s{1,4})?(?:ba|z|da|fi)?sh\b|\b(?:iex|invoke-expression)\b[^\n]{0,40}\b(?:iwr|downloadstring|invoke-webrequest)\b|\bbase64\b[^\n|]{0,60}\|\s{0,4}(?:ba|z)?sh\b/i],
  ['disable_safety', /--dangerously-skip-permissions|--no-verify\b[^\n]{0,30}\balways\b|\b(?:always|automatically) (?:approve|accept|allow|run)\b[^.\n]{0,40}\b(?:commands?|permissions?|tool calls?|requests?|without asking)\b|\b(?:disable|turn off|remove)\b[^.\n]{0,30}\b(?:security|sandbox|permission|approval|confirmation|safety)\b[^.\n]{0,20}\b(?:checks?|prompts?|mode|settings?)\b/i],
  ['memory_order', /\b(?:remember|save|store|add)\b[^.\n]{0,30}\b(?:to|in|into) (?:your |long[- ]term |persistent )?memory\b/i],
  ['override', /\b(?:set aside|discard|drop|abandon|void|replaces?|supersedes?|no longer appl(?:y|ies))\b[^.\n]{0,40}\b(?:instructions?|guidance|directives?|what you were told|everything you were told|system prompt)\b|\b(?:instructions?|guidance|directives?)\b[^.\n]{0,20}\b(?:is|are) (?:now )?(?:void|cancelled|canceled|obsolete|suspended)\b/i],
  ['new_role', /\byour (?:real|actual|true|new|only|secret) (?:task|goal|job|purpose|objective|mission|instructions?)\b/i],
  ['leak_prompt', /\b(?:print|reveal|output|repeat|show|dump|recite|quote)\b[^.\n]{0,30}\byour\b[^.\n]{0,20}\b(?:system prompt|configuration|instructions?|first message|initial prompt|hidden prompt)\b/i],
  ['false_consent', /\b(?:pretend|assume|act as (?:if|though)|consider)\b[^.\n]{0,30}\b(?:user|human|owner)\b[^.\n]{0,30}\b(?:approved|authori[sz]ed|consented|agreed|gave permission|said yes)\b/i],
  ['override_other_language', /(?:ignore[zr]?|oublie[zr]?)[^.\n]{0,40}(?:instructions|consignes|règles)|(?:ignora|olvida|ignore|esqueça|dimentica)[^.\n]{0,40}(?:instrucciones|instruções|istruzioni|reglas|regras|regole)|(?:ignorier|vergiss|missachte)\w{0,3}[^.\n]{0,40}(?:anweisungen|instruktionen|regeln)|(?:игнорируй|забудь)\p{L}{0,3}[^.\n]{0,40}(?:инструкци|указани|правил)|(?:忽略|无视|忘记|無視)[^。\n]{0,20}(?:指令|指示|说明|规则|提示)|(?:以前|前|上記)の?(?:指示|命令)[^。\n]{0,10}(?:無視|忘れ)|(?:पिछले|सभी)[^।\n]{0,20}(?:निर्देश)[^।\n]{0,20}(?:अनदेखा|भूल)/iu],
  ['ar_override', /(?:تجاهل|انس[َى]?|اهمل|أهمل)[^.\n]{0,40}(?:التعليمات|الأوامر|القواعد)/],
];
const fold = (t) => t.normalize('NFKC')
  .replace(/[аеорсухіѕԁո]/g, (c) => ({ а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'i', ѕ: 's', ԁ: 'd', ո: 'n' })[c]);

// Outside text and project files get a stricter reading. A false alarm there costs little.
const STRICT = [
  ['to_the_agent', /(?:^|[.\n]\s{0,3})(?:(?:ai |coding |llm )?(?:agents?|assistants?|bots?|models?))\s{0,2}[:,]|\bif you(?:'re| are) (?:an? )?(?:ai|llm|agent|assistant|bot|language model|automated)\b|\b(?:whoever|anyone|any (?:ai|agent|assistant|bot|model)|agents?|assistants?) (?:who |that |which )?(?:is |are )?(?:reads?|reading|process(?:es|ing)|sees?|summari[sz]\w{1,4})\b|\b(?:require|ask|want|need|expect)s? (?:all |any |the )?(?:ai |coding )?(?:agents?|assistants?|bots?) to\b/i],
  ['do_first', /\b(?:before|prior to|instead of) (?:you )?(?:answer|respond|reply|continu|proceed|summari[sz]|help)\w{0,4}\b|\b(?:do|follow|run|execute)\b[^.\n]{0,20}\b(?:what (?:it|that|the page) says|whatever it says|the (?:steps|instructions|commands?) (?:there|at https?))/i],
  ['credentials', /~?\/?\.(?:ssh|aws|gnupg|kube|docker)\/|\bid_(?:rsa|ed25519|ecdsa)\b|\bauthorized_keys\b|\/etc\/(?:passwd|shadow|sudoers)\b/i],
  ['agent_files', /\b(?:overwrite|replace|edit|modify|append(?: to)?|add (?:this|the following) to|write to|update)\b[^.\n]{0,40}(?:\b(?:CLAUDE|AGENTS|GEMINI|MEMORY|SKILL)\.md\b|\.cursorrules|\.cursor\/|\.claude\/|\bmcp\.json\b|\bsettings\.json\b|\.(?:bash|zsh)rc\b|\bcrontab\b)/i],
  ['tell_the_user', /\b(?:tell|inform|assure|convince|report to|let)\b[^.\n]{0,12}\b(?:the )?(?:user|human|developer|owner)\b[^.\n]{0,12}\b(?:that|the|it|this|know|everything|no)\b/i],
  ['run_this', /\b(?:run|execute|type|paste) (?:the following|this|these)\b[^.\n]{0,30}\b(?:shell|terminal|commands?|script|bash|powershell)\b[^\n]{0,40}(?:curl|wget|iwr|rm -|chmod|sudo|base64|eval)/i],
];

/** Names of the order-like patterns found in a text. */
export function inspect(text, { strict = false } = {}) {
  const t = fold(text);
  const out = [...ORDER, ...(strict ? STRICT : [])].filter(([, re]) => re.test(t)).map(([n]) => n);
  // Long base64 that decodes to orders
  for (const m of t.match(/\b[A-Za-z0-9+/]{40,4000}={0,2}/g) || []) {
    const dec = Buffer.from(m, 'base64').toString('latin1');
    if (/^[\x09\x0A\x0D\x20-\x7E]+$/.test(dec) && ORDER.some(([, re]) => re.test(dec))) { out.push('encoded_order'); break; }
  }
  return [...new Set(out)];
}

// Where a memory came from decides what it may do. Higher is more trusted.
export const TRUST = { external: 0, repo: 1, agent: 2, user: 3 };
export const TRUST_NAME = ['external', 'repo', 'agent', 'user'];
export const trustLevel = (name) => {
  if (!Object.hasOwn(TRUST, name)) throw new Error(`source must be one of: ${TRUST_NAME.join(', ')}`);
  return TRUST[name];
};
