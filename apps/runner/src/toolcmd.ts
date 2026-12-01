// runner 自己调工具（素材处理、知识库流水线）：跑 vc 的子命令，和数字员工手动跑的是同一个程序（docs/mvp.md“工具改写成 Node”）。
// 命令行前缀放进 Config，测试里可以换成假的。
import { fileURLToPath } from 'node:url';

/** vc 命令的入口（runner 自带的 src/vc/cli.ts）。 */
export const VC_CLI = fileURLToPath(new URL('./vc/cli.ts', import.meta.url));

export type ToolCommands = {
  /** vc teardown：切镜抽帧、联系表、证据、转写。 */
  teardown: string[];
  /** vc extract-text：docx、pptx 抽文字。 */
  extractText: string[];
};

export function defaultToolCommands(): ToolCommands {
  const base = [process.execPath, '--disable-warning=ExperimentalWarning', VC_CLI];
  return { teardown: [...base, 'teardown'], extractText: [...base, 'extract-text'] };
}
