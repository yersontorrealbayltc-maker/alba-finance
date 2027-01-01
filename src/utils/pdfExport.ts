/**
 * Generates a clean, print-ready PDF document (via browser Print-to-PDF) without external dependencies.
 */
export function openPrintablePdf(params: {
  title: string;
  subtitle: string;
  summaryRows: { label: string; value: string }[];
  tableHeaders?: string[];
  tableRows?: string[][];
  footerNote?: string;
}) {
  const esc = (s: string) =>
    String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

  const tableHtml =
    params.tableHeaders && params.tableRows
      ? `<table>
          <thead><tr>${params.tableHeaders.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead>
          <tbody>${params.tableRows
            .map((r) => `<tr>${r.map((cell) => `<td>${esc(cell)}</td>`).join('')}</tr>`)
            .join('')}</tbody>
        </table>`
      : '';

  const html = `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <title>${esc(params.title)}</title>
  <style>
    body { font-family: Inter, system-ui, sans-serif; color: #0f172a; padding: 28px; margin: 0; }
    .brand { color: #ea580c; font-weight: 800; font-size: 12px; letter-spacing: 0.08em; text-transform: uppercase; }
    h1 { margin: 6px 0 4px; font-size: 22px; }
    .sub { color: #475569; font-size: 13px; margin-bottom: 18px; }
    .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px; margin-bottom: 20px; }
    .kv { border: 1px solid #cbd5e1; border-radius: 10px; padding: 10px 12px; }
    .kv .k { font-size: 11px; color: #64748b; }
    .kv .v { font-size: 15px; font-weight: 800; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; margin-top: 12px; }
    th, td { border-bottom: 1px solid #e2e8f0; padding: 8px 6px; text-align: left; }
    th { background: #f8fafc; font-weight: 700; color: #334155; }
    .footer { margin-top: 22px; font-size: 11px; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 10px; }
  </style>
</head>
<body>
  <div class="brand">Alba Fitness · Alba Finance</div>
  <h1>${esc(params.title)}</h1>
  <div class="sub">${esc(params.subtitle)}</div>
  <div class="grid">
    ${params.summaryRows
      .map((r) => `<div class="kv"><div class="k">${esc(r.label)}</div><div class="v">${esc(r.value)}</div></div>`)
      .join('')}
  </div>
  ${tableHtml}
  <div class="footer">${esc(params.footerNote || 'Documento generado por Alba Finance · Imprime o guarda como PDF.')}</div>
  <script>window.onload = function(){ window.print(); };</script>
</body>
</html>`;

  const w = window.open('', '_blank', 'width=900,height=700');
  if (w) {
    w.document.open();
    w.document.write(html);
    w.document.close();
  } else {
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${params.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.html`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
