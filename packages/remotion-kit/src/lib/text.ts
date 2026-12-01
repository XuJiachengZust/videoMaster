// 文字宽度和标点的小工具，Node 和 Remotion 两边共用（只用纯 TS，不碰 DOM 和 node:*）。

// 中文、全角字符算 1 个字宽，ASCII 字母数字和空格算半个
const HALF_WIDTH = /[ -~｡-ﾟ]/;

export const textUnits = (text: string): number => {
  let units = 0;
  for (const ch of text) {
    units += HALF_WIDTH.test(ch) ? 0.5 : 1;
  }
  return units;
};

// 断句用的标点：句末标点必断，逗号类在凑够字数后断
export const SENTENCE_END = /[。！？!?…]+$/;
export const CLAUSE_END = /[，、；：,;:。！？!?…]+$/;

// 字幕里不显示的结尾标点；问号、感叹号保留
const DROP_TRAILING = /[，、；：,;:。.…—]+$/;

export const displayText = (text: string): string => {
  return text.trim().replace(DROP_TRAILING, '').trim();
};

const isAsciiWord = (ch: string | undefined) => ch !== undefined && /[A-Za-z0-9]/.test(ch);

// 两个词拼在一起时，英文和数字之间补一个空格
export const needsSpace = (left: string, right: string): boolean => {
  return isAsciiWord(left.at(-1)) && isAsciiWord(right.at(0));
};

// 把标题拆成 lines 行：各行字宽尽量一样，只在词边界断（Intl.Segmenter 分词，浏览器和 Node 都有），
// 优先在空格和标点后面断，标点不放行首。想自己定断行位置，就在标题里断开处写一个空格（“拍了一百条 口播没客户？”）。
const LINE_START_FORBIDDEN = /^[，。！？、；：,.!?;:…」』”’）)》]/;
const BREAK_AFTER = /[，。！？、；：,.!?;:…]$/;

const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh-CN', {granularity: 'word'}) : null;

const wordsOf = (text: string): string[] => {
  if (segmenter) return Array.from(segmenter.segment(text), (s) => s.segment);
  // 没有分词器时按字拆，英文单词和数字连在一起
  const pieces: string[] = [];
  for (const ch of text) {
    const last = pieces.at(-1);
    if (last !== undefined && needsSpace(last, ch)) pieces[pieces.length - 1] = last + ch;
    else pieces.push(ch);
  }
  return pieces;
};

export const splitBalanced = (text: string, lines: number): string[] => {
  const pieces = wordsOf(text.trim());
  const whole = pieces.join('').replace(/\s+/g, ' ');
  if (lines <= 1 || pieces.length <= 1) return [whole];
  const n = Math.min(lines, pieces.length);
  const average = textUnits(whole.replace(/\s/g, '')) / n;

  const cost = (cuts: number[]) => {
    let total = 0;
    const bounds = [0, ...cuts, pieces.length];
    for (let k = 0; k < bounds.length - 1; k++) {
      const line = pieces.slice(bounds[k], bounds[k + 1]).join('').trim();
      if (!line || LINE_START_FORBIDDEN.test(line)) return Infinity;
      total += (textUnits(line.replace(/\s/g, '')) - average) ** 2;
    }
    for (const cut of cuts) {
      if (/^\s$/.test(pieces[cut - 1]!) || /^\s$/.test(pieces[cut]!)) total -= 6;
      else if (BREAK_AFTER.test(pieces[cut - 1]!)) total -= 2;
    }
    return total;
  };

  // 行数最多 3、字数不多，直接枚举断点；同分取靠前的
  let best: number[] = [];
  let bestCost = Infinity;
  const search = (from: number, cuts: number[]) => {
    if (cuts.length === n - 1) {
      const c = cost(cuts);
      if (c < bestCost) {
        bestCost = c;
        best = cuts;
      }
      return;
    }
    for (let i = from; i < pieces.length; i++) search(i + 1, [...cuts, i]);
  };
  search(1, []);
  if (!best.length) return [whole];
  const bounds = [0, ...best, pieces.length];
  return bounds.slice(0, -1).map((start, k) => pieces.slice(start, bounds[k + 1]).join('').trim().replace(/\s+/g, ' '));
};
