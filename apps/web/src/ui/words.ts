/** "1 student", "2 students", "1,250 students": a count with the right word after it. */
export function count(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en-NG')} ${n === 1 ? one : many}`;
}
