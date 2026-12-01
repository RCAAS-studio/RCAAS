/**
 * Finalize answers 202 and finishes in the background (routes/assets.js, 2026-11-27). For tests
 * that check finalize's outcome, wait for the job and answer as finalize used to: the job's
 * status code and error, or 200 with its result. `request(method, url, body, cookie)` is the
 * fixture's own; `res` its answer to the POST.
 */
export async function settleFinalize(request, method, url, cookie, res) {
  if (method !== 'POST' || !/\/finalize(\?|$)/.test(url) || ![200, 202].includes(res.status) || !res.json?.status) return res;
  let view = res.json;
  for (let i = 0; view?.status === 'processing'; i++) {
    if (i > 500) throw new Error(`finalize job at ${url} never finished`);
    await new Promise((r) => setTimeout(r, 20));
    view = (await request('GET', url.split('?')[0], undefined, cookie)).json;
  }
  return view.status === 'failed'
    ? { ...res, status: view.code, json: { error: view.error }, job: view }
    : { ...res, status: 200, json: view.result, job: view };
}
