import katex from 'katex';
import 'katex/dist/katex.min.css';

const cjkRun = /[　-〿㐀-䶿一-鿿豈-﫿＀-￯]+/g;
const textCommand = /\\(?:text|textrm|textsf|textbf|textit|mathrm|mbox|operatorname)\s*\{[^{}]*\}/g;

function wrapCjk(tex: string): string {
  let result = '';
  let last = 0;
  for (const match of tex.matchAll(textCommand)) {
    result += tex.slice(last, match.index).replace(cjkRun, (run) => `\\text{${run}}`) + match[0];
    last = match.index! + match[0].length;
  }
  return result + tex.slice(last).replace(cjkRun, (run) => `\\text{${run}}`);
}

export function renderMath(
  tex: string,
  display: boolean,
  output: 'html' | 'mathml' = 'html',
): string {
  return katex.renderToString(wrapCjk(tex), {
    displayMode: display,
    throwOnError: false,
    strict: 'ignore',
    output,
  });
}
