// A strict reader for the block-YAML subset the contract records use (MSGR-16.17-DESKTOP): nested maps, lists of
// scalars or maps, comments, and plain, single- or double-quoted scalars (true/false/null and integers typed). It
// throws on anything else (flow collections, anchors, multi-line scalars, tabs, bad indentation) instead of
// guessing, so a test never asserts on a misread record. The lane itself parses the same files with PyYAML.
const scalar = (raw) => {
  const text = raw.trim();
  if (text.startsWith("'")) {
    if (!text.endsWith("'") || text.length < 2) throw new Error(`unterminated scalar: ${raw}`);
    return text.slice(1, -1).replaceAll("''", "'");
  }
  if (text.startsWith('"')) return JSON.parse(text);
  if (/^[[{&*!|>%@`]/.test(text)) throw new Error(`unsupported YAML scalar: ${raw}`);
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (text === 'null' || text === '~') return null;
  if (/^-?(0|[1-9]\d*)$/.test(text)) return Number(text);
  return text;
};
const keyValue = (text) => {
  const m = /^([A-Za-z0-9_.-]+):(?: (.*))?$/.exec(text);
  if (!m) throw new Error(`not a key: value line: ${text}`);
  return [m[1], m[2]];
};

export function parseYamlSubset(source) {
  const lines = [];
  for (const raw of source.split('\n')) {
    if (raw.includes('\t')) throw new Error('tabs are not supported');
    const body = raw.replace(/\s+#.*$/, '').replace(/^\s*#.*$/, '');
    if (body.trim() === '') continue;
    lines.push({ indent: body.length - body.trimStart().length, text: body.trim() });
  }
  let i = 0;
  const block = (indent) => {
    const first = lines[i];
    if (!first || first.indent !== indent) throw new Error(`bad indentation near: ${first?.text}`);
    if (first.text === '-' || first.text.startsWith('- ')) {
      const list = [];
      while (i < lines.length && lines[i].indent === indent && (lines[i].text === '-' || lines[i].text.startsWith('- '))) {
        const rest = lines[i].text.slice(2);
        if (/^[A-Za-z0-9_.-]+:(?: |$)/.test(rest)) { lines[i] = { indent: indent + 2, text: rest }; list.push(block(indent + 2)); }
        else { i++; list.push(scalar(rest)); }
      }
      return list;
    }
    const map = {};
    while (i < lines.length && lines[i].indent === indent && !lines[i].text.startsWith('- ')) {
      const [key, value] = keyValue(lines[i].text);
      if (Object.hasOwn(map, key)) throw new Error(`duplicate key: ${key}`);
      i++;
      if (value !== undefined && value.trim() !== '') { map[key] = value.trim() === '[]' ? [] : scalar(value); continue; }
      const next = lines[i];
      if (next && (next.indent > indent || (next.indent === indent && next.text.startsWith('- ')))) map[key] = block(next.indent);
      else map[key] = null;
    }
    return map;
  };
  const doc = block(0);
  if (i !== lines.length) throw new Error(`unparsed content near: ${lines[i].text}`);
  return doc;
}
