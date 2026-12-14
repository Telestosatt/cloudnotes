/* What the Embed tool makes of a pasted link or embed code. */
import assert from 'node:assert/strict';
import { pageOfPlayer, parseEmbedInput, type EmbedTarget } from '../src/shared/embed';
import { bodyTextOf } from '../src/shared/search';

let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
  } catch (e) {
    console.error(`FAIL: ${name}\n`, e);
    process.exitCode = 1;
  }
}
const ok = (raw: string) => {
  const r = parseEmbedInput(raw);
  assert.ok(!('error' in r), `${raw}: ${'error' in r ? r.error : ''}`);
  return r as EmbedTarget;
};
const err = (raw: string) => {
  const r = parseEmbedInput(raw);
  assert.ok('error' in r, `${raw} should be refused`);
  return (r as { error: string }).error;
};

test("CloudSilo's whole embed code: the address and its height are kept, the script is not", () => {
  const code = `<iframe id="sb-transfer-vi9fdg3ulj4z" src="https://cloudsilo.tarkle.tech/v/vi9fdg3ulj4z" style="width:100%;border:none;min-height:600px;" loading="lazy" allowfullscreen></iframe>
<script>window.addEventListener('message',function(e){if(e.data&&e.data.type==='sb-height'&&e.data.id==='vi9fdg3ulj4z'){var f=document.getElementById('sb-transfer-vi9fdg3ulj4z');if(f)f.style.minHeight=e.data.height+'px';}});</script>`;
  assert.deepEqual(ok(code), { src: 'https://cloudsilo.tarkle.tech/v/vi9fdg3ulj4z', host: 'cloudsilo.tarkle.tech', video: false, height: 600 });
  assert.deepEqual(ok('https://cloudsilo.tarkle.tech/v/vi9fdg3ulj4z'), { src: 'https://cloudsilo.tarkle.tech/v/vi9fdg3ulj4z', host: 'cloudsilo.tarkle.tech', video: false, height: 600 });
  assert.equal(ok('<iframe width="560" height="315" src="https://example.org/p?a=1&amp;b=2"></iframe>').src, 'https://example.org/p?a=1&b=2');
  assert.equal(ok('<iframe width="560" height="315" src="https://example.org/p"></iframe>').height, 315);
  assert.equal(ok('cloudsilo.tarkle.tech/v/x').src, 'https://cloudsilo.tarkle.tech/v/x', 'no https:// typed');
});

test('YouTube: every kind of link becomes the player address; Shorts are tall; start times and playlists are kept', () => {
  const yt = (raw: string) => {
    const r = ok(raw);
    return [r.src, r.height, r.host, r.video];
  };
  assert.deepEqual(yt('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), ['https://www.youtube.com/embed/dQw4w9WgXcQ', 'auto', 'www.youtube.com', true]);
  assert.deepEqual(yt('https://youtu.be/dQw4w9WgXcQ?si=abc'), ['https://www.youtube.com/embed/dQw4w9WgXcQ', 'auto', 'www.youtube.com', true]);
  assert.deepEqual(yt('https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=90'), ['https://www.youtube.com/embed/dQw4w9WgXcQ?start=90', 'auto', 'www.youtube.com', true]);
  assert.equal(ok('https://youtu.be/dQw4w9WgXcQ?t=1m30s').src, 'https://www.youtube.com/embed/dQw4w9WgXcQ?start=90');
  assert.deepEqual(yt('https://www.youtube.com/shorts/abcdefghijk'), ['https://www.youtube.com/embed/abcdefghijk', 'tall', 'www.youtube.com', true]);
  assert.equal(ok('https://www.youtube.com/live/abcdefghijk').src, 'https://www.youtube.com/embed/abcdefghijk');
  assert.equal(ok('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PL123_ab').src, 'https://www.youtube.com/embed/dQw4w9WgXcQ?list=PL123_ab');
  assert.equal(ok('https://www.youtube.com/playlist?list=PL123_ab').src, 'https://www.youtube.com/embed/videoseries?list=PL123_ab');
  assert.equal(
    ok('<iframe width="560" height="315" src="https://www.youtube.com/embed/dQw4w9WgXcQ?si=x" title="YouTube video player" allowfullscreen></iframe>').height,
    315,
    "YouTube's own code: its height is used",
  );
  assert.equal(ok('youtube.com/watch?v=dQw4w9WgXcQ').src, 'https://www.youtube.com/embed/dQw4w9WgXcQ');
});

test('Vimeo and Loom pages become their players', () => {
  assert.deepEqual([ok('https://vimeo.com/123456789').src, ok('https://vimeo.com/123456789').host], ['https://player.vimeo.com/video/123456789', 'player.vimeo.com']);
  assert.equal(ok('https://vimeo.com/123456789/abcdef12').src, 'https://player.vimeo.com/video/123456789?h=abcdef12');
  assert.equal(ok('https://www.loom.com/share/0123456789abcdef0123456789abcdef').src, 'https://www.loom.com/embed/0123456789abcdef0123456789abcdef');
});

test('refused: empty, not https, scripts or other HTML, nonsense', () => {
  assert.match(err(''), /Paste a link/);
  assert.match(err('http://example.org/v'), /https/);
  assert.match(err('javascript:alert(1)'), /https|valid/);
  assert.match(err('<script>alert(1)</script>'), /iframe/);
  assert.match(err('<iframe></iframe>'), /no address/);
  assert.match(err('<iframe src="javascript:alert(1)"></iframe>'), /https/);
  assert.match(err('<iframe src="data:text/html,hi"></iframe>'), /https/);
  assert.match(err('not a link at all'), /valid/);
});

test("an embed's caption is part of the note's searchable text", () => {
  const body = 'Intro\n\n[SAP asset session 3](https://www.youtube.com/embed/abcdefghijk "embed auto w50%")\n\nEnd';
  assert.match(bodyTextOf(body), /SAP asset session 3/);
  assert.ok(!bodyTextOf(body).includes('youtube.com/embed'), 'the address itself is not');
});


test('Open in new tab: a video player opens as its normal page (YouTube answers Error 153 to the bare player address)', () => {
  assert.equal(pageOfPlayer('https://www.youtube.com/embed/dQw4w9WgXcQ'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(pageOfPlayer('https://www.youtube.com/embed/dQw4w9WgXcQ?start=90&list=PLabc'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLabc&t=90s');
  assert.equal(pageOfPlayer('https://www.youtube-nocookie.com/embed/videoseries?list=PLabc'), 'https://www.youtube.com/playlist?list=PLabc');
  assert.equal(pageOfPlayer('https://player.vimeo.com/video/123456?h=abcdef'), 'https://vimeo.com/123456/abcdef');
  assert.equal(pageOfPlayer('https://www.loom.com/embed/0123456789abcdef0123'), 'https://www.loom.com/share/0123456789abcdef0123');
  assert.equal(pageOfPlayer('https://cloudsilo.tarkle.tech/v/vi9fdg3ulj4z'), 'https://cloudsilo.tarkle.tech/v/vi9fdg3ulj4z');
});

console.log(`${passed}/6 embed tests passed`);
