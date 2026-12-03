// Render a small, safe subset of Markdown used in advisor messages.
const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));

function inline(text) {
  return escapeHtml(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
}

export function formatAdvisorMessage(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let paragraph = [];
  let items = [];
  let listType = '';
  const flushParagraph = () => { if (paragraph.length) blocks.push(`<p>${paragraph.map(inline).join('<br>')}</p>`); paragraph = []; };
  const flushList = () => { if (items.length) blocks.push(`<${listType}>${items.map(item => `<li>${inline(item)}</li>`).join('')}</${listType}>`); items = []; listType = ''; };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    const trimmed = line.trim();
    if (!trimmed || /^[-*_]{3,}$/.test(trimmed)) { flushParagraph(); flushList(); continue; }
    if (trimmed.startsWith('|') && /^\|?[\s:|-]+\|?$/.test((lines[index + 1] || '').trim())) {
      flushParagraph(); flushList();
      const cells = row => row.trim().replace(/^\||\|$/g, '').split('|').map(cell => inline(cell.trim()));
      const headers = cells(trimmed);
      index += 2;
      const rows = [];
      while (index < lines.length && lines[index].trim().startsWith('|')) { rows.push(cells(lines[index])); index++; }
      index--;
      blocks.push(`<div class="chat-table-wrap"><table><thead><tr>${headers.map(cell => `<th scope="col">${cell}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    const heading = /^#{1,4}\s+(.+)$/.exec(trimmed);
    if (heading) { flushParagraph(); flushList(); blocks.push(`<h3>${inline(heading[1])}</h3>`); continue; }
    const list = /^(?:([-*+])\s+|(\d+)[.)]\s+)(.+)$/.exec(trimmed);
    if (list) {
      flushParagraph();
      const type = list[2] ? 'ol' : 'ul';
      if (listType && listType !== type) flushList();
      listType = type;
      items.push(list[3]);
      continue;
    }
    flushList();
    paragraph.push(trimmed.replace(/^>\s?/, ''));
  }
  flushParagraph();
  flushList();
  return blocks.join('');
}
