// Compiles design-system/project/tokens.json into web/src/tokens.css, and a copy for the project page in docs/.
import { readFileSync, writeFileSync } from 'node:fs'
const t = JSON.parse(readFileSync('design-system/project/tokens.json', 'utf8'))
type Token = { name: string; value: string | Record<string, string> }
const vars = (theme: string) => [...t.color.tokens, ...t.shadow.tokens].map((x: Token) => `  --${x.name}: ${typeof x.value === 'string' ? x.value : x.value[theme]};`).join('\n')
const plain = [...t.spacing.tokens, ...t.radius.tokens].map((x: Token) => `  --${x.name}: ${x.value};`).join('\n')
const css = `/* Generated from design-system/project/tokens.json by scripts/tokens.ts */
:root {\n  color-scheme: light;\n${vars('light')}\n${plain}\n  --font-sans: ${t.type.families.sans};\n  --font-mono: ${t.type.families.mono};\n}
@media (prefers-color-scheme: dark) {\n:root:not([data-theme=light]) {\n  color-scheme: dark;\n${vars('dark')}\n}\n}\n:root[data-theme=dark] {\n  color-scheme: dark;\n${vars('dark')}\n}\n`
for (const file of ['web/src/tokens.css', 'docs/tokens.css']) writeFileSync(file, css)
