/** The HTML beside a heading in a two-column table, for example `<th>Model</th><td>EX-3000</td>`. Null if it's not there. */
export function cell(html: string, heading: string): string | null {
  const start = html.indexOf(`>${heading}</th>`);
  if (start < 0) return null;
  const from = html.indexOf("<td", start);
  const end = html.indexOf("</td>", from);
  // A heading with nothing beside it mustn't pick up the next one's value
  const next = html.indexOf("<th", start);
  if (from < 0 || end < 0 || (next >= 0 && next < from)) return null;
  return html.slice(html.indexOf(">", from) + 1, end).trim();
}
