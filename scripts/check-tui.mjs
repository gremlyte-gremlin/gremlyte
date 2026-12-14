// TUI guardrail: fails on patterns the design system forbids. Run: npm run check:tui
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const palette = '(red|blue|pink|green|yellow|orange|purple|violet|gray|slate|zinc|neutral|stone|amber|emerald|teal|cyan|sky|indigo|fuchsia|rose|lime)';
const rules = [
  [/\brounded-/, 'rounded-*'], [/\bshadow-/, 'shadow-*'], [/\btext-white\b/, 'text-white'],
  [new RegExp(String.raw`\b${palette}-\d{2,3}\b`), 'raw palette color'],
  [/from ['"](lucide-react|recharts)['"]/, 'lucide-react/recharts import'],
  [/\banimate-pulse\b/, 'animate-pulse'],
  [/var\(--color-id-/, 'identity color outside components/tui.tsx', f => f.replaceAll(String.fromCharCode(92), '/').endsWith('components/tui.tsx')],
];
const walk = d => readdirSync(d).flatMap(n => {
  const p = join(d, n);
  return statSync(p).isDirectory() ? walk(p) : p.endsWith('.tsx') ? [p] : [];
});
let total = 0;
for (const file of ['app', 'components'].flatMap(walk)) {
  readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
    for (const [re, name, skip] of rules) {
      if (re.test(line) && !skip?.(file)) { console.log(`${file}:${i + 1}: ${name}`); total++; }
    }
  });
}
console.log(`${total} violation(s)`);
process.exit(total ? 1 : 0);
