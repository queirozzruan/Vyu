import { cp, mkdir } from 'node:fs/promises';

const output = new URL('../public/pdf/', import.meta.url);
const input = new URL('../node_modules/pdfjs-dist/', import.meta.url);
await mkdir(output, { recursive: true });
await Promise.all(['cmaps', 'standard_fonts', 'wasm'].map(directory =>
  cp(new URL(directory, input), new URL(directory, output), { recursive: true }),
));
await cp(new URL('LICENSE', input), new URL('LICENSE', output));
