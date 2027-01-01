// Turns "4K: Batman Begins-2005-2160p" into { title:'Batman Begins', year:2005, q:'4K' }
const QUAL = [[/\b(2160p|4k|uhd|3840p)\b/i, '4K'], [/\b(1080[pi]|fhd|full ?hd)\b/i, 'FHD'], [/\b(720p|hd)\b/i, 'HD'], [/\b(480p|576p|sd)\b/i, 'SD']];
const JUNK = /\b(2160p|1080[pi]|720p|576p|480p|4k|uhd|fhd|hdr(10)?\+?|dv|x26[45]|h\.?26[45]|hevc|10 ?bit|web[- .]?(dl|rip)|blu[- ]?ray|br[- ]?rip|dvd[- ]?rip|hdtv|hdcam|remux|multi[- ]?sub(s)?|aac|ac3|dts|ddp?5\.1)\b/ig;
function quality(s) { for (const [r, q] of QUAL) if (r.test(s)) return q; return ''; }
function clean(raw, kind) {
  let s = String(raw || '').replace(/[\u2500-\u27bf]+/g, ' ').trim(), year = 0;
  const q = quality(s);
  if (kind === 'live') {
    s = s.replace(/^\s*(\|?[A-Z]{2,4}\|?\s*[:|]|\[[A-Z]{2,4}\]|[A-Z]{2,3}\s+-\s+)\s*/, '').replace(/\b(4K|UHD|FHD|HD|SD|HEVC|H\.?265|RAW|50 ?FPS|60 ?FPS|1080[pi]|720p|2160p)\b/g, ' ').replace(/[ᴴᴰᶠᵁᴿᴬᵂ⁴ᴷ]+/g, ' ');
  } else {
    s = s.replace(/^\s*(movies?|films?|series|4k|uhd|vod)\s*[:|]\s*/i, '').replace(/^\s*(\|[A-Z]{2,5}\||\[[A-Z]{2,5}\]|[A-Z]{2,3}\s*[:|]|(?:EN|UK|US|FR|DE|ES|IT|NL|PT|AR|TR|PL)\s+-)\s*/, '');
    const cy = new Date().getFullYear() + 2, ok = y => y >= 1900 && y <= cy;
    let m = s.match(/[([](\d{4})[)\]]/);
    if (m && ok(+m[1])) { year = +m[1]; s = s.replace(m[0], ' '); }
    else if ((m = s.match(/^(.+?)\s*[-–. ]\s*((?:19|20)\d{2})\s*(?:[-–. ]+(?=\S*(?:\d{3,4}p|4k|web|blu|hdr|uhd))(.*))?$/i)) && ok(+m[2]) && (m[3] || /[-–]\s*\d{4}\s*$/.test(s))) { year = +m[2]; s = m[1]; }
    s = s.replace(JUNK, ' ').replace(/[([]\s*[)\]]/g, ' ');
  }
  s = s.replace(/\s{2,}/g, ' ').replace(/^[\s\-–|:.]+|[\s\-–|:]+$/g, '').trim();
  return { title: s || String(raw || '').trim() || 'Untitled', year, q };
}
const gkey = (t, y) => t.toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '') + (y ? ':' + y : '');
const norm = t => String(t || '').toLowerCase().normalize('NFKD').replace(/\b(hd|fhd|uhd|sd|4k|hevc|uk|us|usa)\b/g, '').replace(/[^\p{L}\p{N}+]+/gu, '');
module.exports = { clean, gkey, norm };
