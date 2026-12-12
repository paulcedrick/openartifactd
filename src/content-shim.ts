// In single-host mode pages run sealed, in an opaque origin, where the browser throws on localStorage,
// sessionStorage and document.cookie. Many pages touch those at startup (a theme switch, a saved tab) and would stop
// at the first error. These few lines put in-memory stand-ins in their place: the page works, and what it saves
// lasts until the page is closed. It only fills in what the browser refused, so in wildcard mode it would do nothing.

const SHIM = `<script>/* openartifactd: storage for sealed pages lasts for this visit */(function(){function m(){var d=new Map();return{get length(){return d.size},key:function(i){var k=Array.from(d.keys())[i];return k===undefined?null:k},getItem:function(k){k=String(k);return d.has(k)?d.get(k):null},setItem:function(k,v){d.set(String(k),String(v))},removeItem:function(k){d.delete(String(k))},clear:function(){d.clear()}}}["localStorage","sessionStorage"].forEach(function(n){try{window[n].length}catch(e){try{Object.defineProperty(window,n,{value:m(),configurable:true})}catch(e){}}});try{document.cookie}catch(e){try{Object.defineProperty(document,"cookie",{get:function(){return""},set:function(){},configurable:true})}catch(e){}}})();</script>`;

const shimBytes = new TextEncoder().encode(SHIM);

/**
 * Returns the page with the shim placed first inside <head> (or after <html> or the doctype when there's no head
 * tag), so it runs before the page's own scripts without changing how the browser parses the rest.
 */
export function withStorageShim(data: Uint8Array): Uint8Array {
  // latin1 maps each byte to one character, so string positions are byte positions whatever the page's encoding.
  const head = Buffer.from(data.subarray(0, 65536)).toString("latin1");
  let at = 0;
  for (const re of [/<head(\s[^>]*)?>/i, /<html(\s[^>]*)?>/i, /<!doctype[^>]*>/i]) {
    const m = re.exec(head);
    if (m) {
      at = m.index + m[0].length;
      break;
    }
  }
  const out = new Uint8Array(data.length + shimBytes.length);
  out.set(data.subarray(0, at), 0);
  out.set(shimBytes, at);
  out.set(data.subarray(at), at + shimBytes.length);
  return out;
}
