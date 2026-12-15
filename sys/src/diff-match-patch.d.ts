declare module 'diff-match-patch' {
  export default class DiffMatchPatch {
    Diff_Timeout: number;
    diff_main(before: string, after: string, checkLines?: boolean, deadline?: number): Array<[-1 | 0 | 1, string]>;
  }
}
