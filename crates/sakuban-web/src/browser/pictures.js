export async function picture(url, limit) {
  const source = new URL(url);
  if (source.protocol !== 'https:' || source.username || source.password) throw Error('Pictures require HTTPS.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    const response = await fetch(source.href, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: location.protocol === 'https:' ? 'follow' : 'error',
      signal: controller.signal,
    });
    if (!response.ok || !response.body) throw Error('Could not load this picture.');
    if (Number(response.headers.get('content-length')) > limit) throw Error('This picture is too large.');
    const reader = response.body.getReader();
    const chunks = [];
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > limit) throw Error('This picture is too large.');
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return bytes;
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
