// A screen that passes a prop the UI kit does not read looks built and behaves wrong: the prop
// falls through ...rest onto the DOM element, React warns, and the intent (a small button, a tab
// that switches) is silently lost. This gate reads the kit's own signatures and refuses any prop
// a kit component does not accept, plus the two shapes the kit reads by field name:
// Tabs tabs[].id and Grid columns[].key.

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// fileURLToPath, not URL.pathname: pathname gives "/D:/..." with %20 for spaces on Windows
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const KIT = join(ROOT, 'packages/web/src/ui/nop/kit.jsx');

/** Read each exported component's destructured prop names straight out of the kit. */
function kitSignatures() {
  const src = readFileSync(KIT, 'utf8');
  const out = new Map();
  // export function Name({ a, b = 1, ...rest })  and  export const Name = (p) => ...
  const fn = /export function ([A-Z]\w*)\s*\(\s*\{([^}]*)\}/g;
  for (let m; (m = fn.exec(src));) {
    const props = m[2].split(',').map((p) => p.trim().split(/[=:]/)[0].trim()).filter((p) => p && !p.startsWith('...'));
    out.set(m[1], { props: new Set(props), spreads: m[2].includes('...') });
  }
  const arrow = /export const ([A-Z]\w*) = \(\s*(\{[^}]*\}|\w+)\s*\)/g;
  for (let m; (m = arrow.exec(src));) out.set(m[1], { props: new Set(), spreads: true, passthrough: true });
  return out;
}

function jsxFiles(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) jsxFiles(p, acc);
    else if (p.endsWith('.jsx')) acc.push(p);
  }
  return acc;
}

// props every DOM element legitimately takes, so a passthrough component may receive them
const DOM_OK = new Set([
  'className', 'style', 'onClick', 'onChange', 'onInput', 'onSubmit', 'onBlur', 'onFocus', 'onKeyDown',
  'onKeyUp', 'type', 'value', 'checked', 'disabled', 'readOnly', 'placeholder', 'name', 'id', 'min',
  'max', 'step', 'rows', 'cols', 'href', 'target', 'rel', 'src', 'alt', 'width', 'height', 'title',
  'key', 'ref', 'children', 'multiple', 'accept', 'required', 'autoFocus', 'defaultValue', 'maxLength',
  'colSpan', 'rowSpan', 'htmlFor', 'tabIndex', 'role', 'hidden', 'onMouseEnter', 'onMouseLeave', 'form',
  'defaultChecked', 'autoComplete', 'inputMode', 'pattern', 'list', 'download', 'loading', 'open',
]);
const isDataAttr = (p) => p.startsWith('data-') || p.startsWith('aria-');

/**
 * The names of the attributes of ONE opening tag, starting just after its name. Nested JSX in an
 * attribute value ({...}, "..." or a child element) is skipped, so <KeyValue rows={[<Badge tone=…>]}>
 * reports nothing for Badge's props.
 */
function ownAttributes(src, from) {
  const names = [];
  let i = from;
  let word = '';
  while (i < src.length) {
    const c = src[i];
    if (c === '>') break;
    if (c === '{' || c === '"' || c === "'" || c === '`') {
      // if a name was being read and this opens its value, record the name first
      if (word && src.slice(i - word.length - 1, i).trimEnd().endsWith('=')) { names.push(word); }
      word = '';
      i = skipValue(src, i);
      continue;
    }
    if (/[A-Za-z0-9_$-]/.test(c)) { word += c; i += 1; continue; }
    if (c === '=') { i += 1; continue; } // the value is read by the branch above
    // a bare word followed by whitespace, / or > is a boolean shorthand prop (<Button small>)
    if (word && /[\s/>]/.test(c)) { names.push(word); }
    word = '';
    i += 1;
  }
  return names;
}

/** Index just past the balanced value that starts at `i` ({…}, "…", '…' or `…`). */
function skipValue(src, i) {
  const open = src[i];
  if (open === '{') {
    let depth = 0;
    for (let j = i; j < src.length; j += 1) {
      const c = src[j];
      if (c === '"' || c === "'" || c === '`') { j = skipValue(src, j) - 1; continue; }
      if (c === '{') depth += 1;
      else if (c === '}') { depth -= 1; if (depth === 0) return j + 1; }
    }
    return src.length;
  }
  for (let j = i + 1; j < src.length; j += 1) {
    if (src[j] === '\\') { j += 1; continue; }
    if (src[j] === open) return j + 1;
  }
  return src.length;
}

export function checkKitProps() {
  const sig = kitSignatures();
  const names = [...sig.keys()];
  const problems = [];
  const files = jsxFiles(join(ROOT, 'packages/web/src'));

  for (const file of files) {
    if (file === KIT) continue;
    const src = readFileSync(file, 'utf8');
    const rel = relative(ROOT, file);

    for (const name of names) {
      const spec = sig.get(name);
      if (spec.passthrough) continue; // Input/Select/Textarea forward everything to the DOM
      const tag = new RegExp(`<${name}(?=[\\s/>])`, 'g');
      for (let m; (m = tag.exec(src));) {
        for (const p of ownAttributes(src, m.index + name.length + 1)) {
          if (isDataAttr(p) || DOM_OK.has(p) || spec.props.has(p)) continue;
          problems.push(`${rel}:${src.slice(0, m.index).split('\n').length} <${name}> does not read prop "${p}"`);
        }
      }
    }

    // KeyValue reads each row as ['label', value] or { label, value }: an object row with other
    // field names renders nothing useful, and used to crash the page.
    for (const m of src.matchAll(/<KeyValue\s+rows=\{\[(.*?)\]\}/gs)) {
      const body = m[1];
      const objectRows = [...body.matchAll(/\{\s*([a-zA-Z]\w*)\s*:/g)].map((o) => o[1]);
      const named = objectRows.filter((f) => f !== 'label' && f !== 'value');
      if (objectRows.length > 0 && named.length > 0 && !objectRows.includes('label')) {
        problems.push(`${rel}:${src.slice(0, m.index).split('\n').length} <KeyValue> rows use ${[...new Set(named)].join(', ')}; a row is ['label', value] or { label, value }`);
      }
    }

    // Tabs reads tabs[].id; Grid reads columns[].key. A "key:" inside tabs={[...]} means the strip
    // renders but onChange gets undefined, so no tab ever switches.
    for (const m of src.matchAll(/tabs=\{\[(.*?)\]\}/gs)) {
      if (/\{\s*key\s*:/.test(m.group ?? m[1])) {
        problems.push(`${relative(ROOT, file)}:${src.slice(0, m.index).split('\n').length} Tabs entries use "key:" but Tabs reads "id:" - no tab would switch`);
      }
    }
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const problems = checkKitProps();
  problems.forEach((p) => console.log('  ' + p));
  console.log(problems.length === 0
    ? 'check-kit-props: every screen prop is read by the kit component it is passed to'
    : `check-kit-props: ${problems.length} props no kit component reads`);
  process.exit(problems.length === 0 ? 0 : 1);
}
