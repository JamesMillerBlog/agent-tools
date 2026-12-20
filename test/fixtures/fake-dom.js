// Minimal DOM harness for the grant page tests. innerHTML/outerHTML throw: the page must use textContent.
class TextNode { constructor(t) { this.text = t; } }
export class El {
  constructor(tag, doc) { this.tag = tag; this.doc = doc; this.children = []; this.listeners = {}; this.className = ''; this.hidden = false; this.disabled = false; this.value = ''; this.attrs = {}; }
  get textContent() { return this.children.map(c => (c instanceof TextNode ? c.text : c.textContent)).join(''); }
  set textContent(v) { this.children = v === '' ? [] : [new TextNode(String(v))]; }
  set innerHTML(_) { throw new Error('innerHTML is forbidden'); }
  set outerHTML(_) { throw new Error('outerHTML is forbidden'); }
  append(...nodes) { for (const n of nodes) this.children.push(typeof n === 'string' ? new TextNode(n) : n); }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  select() {}
  click() { return Promise.all((this.listeners.click ?? []).map(fn => fn({ target: this }))); }
  *descendants() { for (const c of this.children) if (c instanceof El) { yield c; yield* c.descendants(); } }
}
export function makeDocument(ids) {
  const doc = { byId: {}, createElement: tag => new El(tag, doc), getElementById: id => doc.byId[id] ?? null };
  for (const [id, tag] of Object.entries(ids)) doc.byId[id] = new El(tag, doc);
  // everything outside #list/#output children is page chrome; roots for tag scans
  doc.allTags = () => Object.values(doc.byId).flatMap(e => [e.tag, ...[...e.descendants()].map(d => d.tag)]);
  return doc;
}
export const GRANT_IDS = { status: 'p', list: 'div', exp: 'p', sign: 'button', output: 'section', signed: 'pre', out: 'textarea', copy: 'button' };
export const REGISTER_IDS = { status: 'p', register: 'button', output: 'section', out: 'textarea', copy: 'button' };
