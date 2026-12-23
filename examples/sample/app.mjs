// A tiny app to try qa-gard on: a shopping list kept in memory. No dependencies.
//   node examples/sample/app.mjs        http://localhost:4400
import { createServer } from 'node:http';

const items = [];
const escape = (text) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

const page = (error = '') => `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<title>Shopping list</title>
<style>
  body { font: 16px/1.5 system-ui, sans-serif; max-width: 32rem; margin: 3rem auto; padding: 0 1rem; }
  form { display: flex; gap: .5rem; align-items: end; } li form { display: inline; }
  input { font: inherit; padding: .3rem .5rem; } button { font: inherit; padding: .3rem .8rem; }
  [role=alert] { color: #b00020; } li { margin: .3rem 0; }
</style>
<main>
  <h1>Shopping list</h1>
  <form method="post" action="/add">
    <label>Item <input name="item" maxlength="40" autofocus></label>
    <button>Add</button>
  </form>
  ${error ? `<p role="alert">${escape(error)}</p>` : ''}
  <p id="count">${items.length === 1 ? '1 item' : `${items.length} items`}</p>
  <ul>
    ${items.map((item, index) => `<li>${escape(item)} <form method="post" action="/remove"><input type="hidden" name="index" value="${index}"><button aria-label="Remove ${escape(item)}">Remove</button></form></li>`).join('\n    ')}
  </ul>
</main>
</html>`;

const body = async (request) => {
	let text = '';
	for await (const chunk of request) text += chunk;
	return new URLSearchParams(text);
};

createServer(async (request, response) => {
	const html = (text, status = 200) => response.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }).end(text);
	const back = () => response.writeHead(303, { location: '/' }).end();
	if (request.method === 'POST' && request.url === '/add') {
		const item = ((await body(request)).get('item') ?? '').trim();
		if (!item) return html(page('Type an item first.'), 422);
		if (items.includes(item)) return html(page(`${item} is already on the list.`), 422);
		items.push(item);
		return back();
	}
	if (request.method === 'POST' && request.url === '/remove') {
		items.splice(Number((await body(request)).get('index')), 1);
		return back();
	}
	if (request.method === 'POST' && request.url === '/reset') {
		items.length = 0;
		return back();
	}
	return html(page());
}).listen(4400, '127.0.0.1', () => console.log('Sample app on http://localhost:4400'));
