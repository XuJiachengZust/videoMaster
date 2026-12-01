// npm run canary：跑所有 provider 的联网测试用例，打印结果表；有失败退出码 1。
import { formatTable, runCanary } from './canary.ts';

const rows = await runCanary(process.env);
console.log(formatTable(rows));
const failed = rows.filter((r) => r.status === 'fail').length;
console.log(`\n${rows.length} 条：通过 ${rows.filter((r) => r.status === 'ok').length}，失败 ${failed}，跳过 ${rows.filter((r) => r.status === 'skip').length}`);
process.exitCode = failed ? 1 : 0;
