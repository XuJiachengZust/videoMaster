// bin/vc 跑的入口：把真实的进程接到 main 上。
import { main } from './main.ts';

const code = await main(process.argv.slice(2), {
  cwd: process.cwd(),
  env: process.env,
  out: (text) => process.stdout.write(text),
  err: (text) => process.stderr.write(text),
});
process.exitCode = code;
