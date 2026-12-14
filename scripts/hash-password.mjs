// Usage: npm run hash-password -- 'my password'   (or pipe it on stdin)
import { hashPassword } from '../lib/auth.ts';

let pw = process.argv[2];
if (!pw) {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  pw = Buffer.concat(chunks).toString().replace(/\r?\n$/, '');
}
if (!pw) { console.error('Provide a password as an argument or on stdin.'); process.exit(1); }
console.log(await hashPassword(pw));
