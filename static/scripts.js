// Behaviour for blog.evanhelbig.com. Loaded with `defer`, from this site only.
//
// The page works without this file: posts, the list of posts and every link
// are plain HTML. This adds the filter and search on the home page, the copy
// buttons, the reading-progress bar, the title effect, the playgrounds and
// the console.
//
// Nothing here writes HTML from text: output goes in with textContent, so what
// a visitor types can never become markup. The Content-Security-Policy in
// templates/base.html also forbids inline script and inline style, so state is
// shown with classes and the `hidden` attribute.

(() => {
    'use strict';

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // --- Home page: filter by topic, search by words ---

    function setupPostFilter() {
        const grid = document.getElementById('blog-grid');
        if (!grid) return;

        const cards = Array.from(grid.querySelectorAll('.card'));
        const noResults = document.getElementById('no-results');
        const tagButtons = Array.from(document.querySelectorAll('.tag-btn'));
        const search = document.getElementById('post-search');

        // What a search looks through: the title and the description on the card.
        const haystack = new Map(
            cards.map((card) => {
                const parts = card.querySelectorAll('.post-card-title, .card-content > p');
                return [card, Array.from(parts, (el) => el.textContent).join(' ').toLowerCase()];
            }),
        );
        let activeTag = 'all';
        let query = '';

        function apply() {
            const words = query.toLowerCase().split(/\s+/).filter(Boolean);
            let shown = 0;
            for (const card of cards) {
                const text = haystack.get(card);
                const matches =
                    (activeTag === 'all' || card.dataset.tag === activeTag) &&
                    words.every((word) => text.includes(word));
                card.hidden = !matches;
                if (matches) shown += 1;
            }
            grid.hidden = shown === 0;
            if (noResults) noResults.hidden = shown !== 0;
        }

        for (const button of tagButtons) {
            button.addEventListener('click', () => {
                activeTag = button.dataset.tag;
                for (const other of tagButtons) {
                    const on = other === button;
                    other.classList.toggle('active', on);
                    other.setAttribute('aria-pressed', String(on));
                }
                apply();
            });
        }

        if (search) {
            search.addEventListener('input', () => {
                query = search.value;
                apply();
            });
            // A browser may restore the box's text when the visitor comes back.
            query = search.value;
            if (query) apply();
        }
    }

    // --- Posts: a COPY button on every code block ---

    function setupCopyButtons() {
        if (!navigator.clipboard) return;
        for (const block of document.querySelectorAll('.post-content pre')) {
            const code = block.querySelector('code');
            if (!code) continue;
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'copy-btn';
            button.textContent = 'COPY';
            button.addEventListener('click', async () => {
                try {
                    await navigator.clipboard.writeText(code.textContent);
                    button.textContent = 'COPIED!';
                } catch {
                    button.textContent = 'FAILED';
                }
                setTimeout(() => {
                    button.textContent = 'COPY';
                }, 2000);
            });
            block.appendChild(button);
        }
    }

    // --- Posts: the bar that shows how far down the page the reader is ---

    function setupReadingProgress() {
        const bar = document.getElementById('reading-progress');
        if (!bar) return;
        let queued = false;

        function update() {
            queued = false;
            const root = document.documentElement;
            const room = root.scrollHeight - root.clientHeight;
            const done = room > 0 ? Math.min(1, Math.max(0, root.scrollTop / room)) : 0;
            bar.style.transform = `scaleX(${done})`;
        }

        // At most one update per frame, and the listener never blocks scrolling.
        function request() {
            if (queued) return;
            queued = true;
            requestAnimationFrame(update);
        }

        window.addEventListener('scroll', request, { passive: true });
        window.addEventListener('resize', request, { passive: true });
        update();
    }

    // --- Titles: letters scramble and settle when the pointer passes over ---

    function setupDecrypt() {
        if (reducedMotion) return;
        const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

        for (const el of document.querySelectorAll('.decrypt')) {
            const target = el.dataset.text;
            if (!target) continue;
            let timer = null;

            el.addEventListener('mouseenter', () => {
                clearInterval(timer);
                let settled = 0;
                timer = setInterval(() => {
                    let text = '';
                    for (let i = 0; i < target.length; i += 1) {
                        const keep = i < settled || target[i] === ' ';
                        text += keep ? target[i] : letters[Math.floor(Math.random() * letters.length)];
                    }
                    el.textContent = text;
                    if (settled >= target.length) {
                        clearInterval(timer);
                        el.textContent = target;
                    }
                    settled += 1 / 3;
                }, 30);
            });
        }
    }

    // --- The demo engine ---
    //
    // The console and the playgrounds run a small Rust program compiled to
    // WebAssembly (wasm-engine/, built into static/wasm/). It is fetched the
    // first time something needs it, never on page load. If it cannot load,
    // the functions below do the same work, so the page still answers; keep
    // the two in step when either changes.
    //
    // It is a demonstration. It encrypts nothing and verifies nothing, and its
    // output says so.

    let engineLoading = null;

    function loadEngine() {
        if (!engineLoading) {
            engineLoading = import('/wasm/blog_wasm_engine.js')
                .then(async (mod) => {
                    await mod.default();
                    return new mod.BlogEngine();
                })
                .catch((error) => {
                    console.warn('[WASM] engine unavailable, using the JavaScript fallback:', error);
                    return null;
                });
        }
        return engineLoading;
    }

    const fallback = {
        genkey() {
            const bytes = crypto.getRandomValues(new Uint8Array(32));
            const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
            return `Generated 256-bit key: 0x${hex}`;
        },
        verify(token) {
            const parts = token.split('.');
            const wellFormed = parts.length === 3 && parts.every(Boolean) && token.startsWith('eyJ');
            return wellFormed
                ? '[DEMO] Shaped like a JWT (header.payload.signature). No key is held here, so no signature was checked.'
                : '[INVALID] Not shaped like a JWT: expected header.payload.signature.';
        },
        encrypt(data) {
            const bytes = new TextEncoder().encode(data);
            const hex = Array.from(bytes, (b) => (b ^ 42).toString(16).padStart(2, '0')).join('');
            return `XOR-42 demo output (not encryption): 0x${hex}`;
        },
        evaluate(policy) {
            const match = /"trust_score":\s*(-?\d+)/.exec(policy);
            const score = match ? Number.parseInt(match[1], 10) : NaN;
            // The same range as the Rust engine's i32.
            if (!Number.isInteger(score) || Math.abs(score) > 2147483647) {
                return '[ERROR] Invalid Policy Syntax. Access Denied.';
            }
            return score >= 80
                ? `[SUCCESS] Policy Passed: Trust Score ${score} Verified.`
                : `[FAILED] Policy Rejected: Trust Score ${score} below threshold (80).`;
        },
    };

    // Runs one engine command and returns { text, fromWasm }.
    async function run(command, input) {
        const engine = await loadEngine();
        const source = engine || fallback;
        const text = command === 'genkey' ? source.genkey() : source[command](input);
        return { text, fromWasm: Boolean(engine) };
    }

    // The colour of a line follows the word it starts with.
    function outputClass(text) {
        if (text.startsWith('[SUCCESS]')) return 'out-ok';
        if (text.startsWith('[FAILED]') || text.startsWith('[INVALID]')) return 'out-fail';
        if (text.startsWith('[ERROR]')) return 'out-warn';
        return '';
    }

    // Puts a result into `parent` as text, with the engine's tag in front.
    function showResult(parent, result) {
        parent.replaceChildren();
        if (result.fromWasm) {
            const tag = document.createElement('span');
            tag.className = 'out-tag';
            tag.textContent = '[WASM_ENGINE] ';
            parent.appendChild(tag);
        }
        const body = document.createElement('span');
        body.className = outputClass(result.text);
        body.textContent = result.text;
        parent.appendChild(body);
    }

    function showMessage(parent, text, className) {
        const span = document.createElement('span');
        span.className = className;
        span.textContent = text;
        parent.replaceChildren(span);
    }

    // --- Posts: playgrounds ---

    function setupPlaygrounds() {
        const commands = new Set(['evaluate', 'encrypt', 'genkey']);
        for (const playground of document.querySelectorAll('.code-playground')) {
            const editor = playground.querySelector('.playground-editor');
            const button = playground.querySelector('.run-btn');
            const output = playground.querySelector('.playground-output');
            if (!editor || !button || !output) continue;
            const command = commands.has(playground.dataset.engine) ? playground.dataset.engine : 'evaluate';

            button.addEventListener('click', async () => {
                button.disabled = true;
                showMessage(output, '[SYSTEM] PROCESSING...', 'out-tag');
                try {
                    showResult(output, await run(command, editor.value));
                } catch {
                    showMessage(output, '[ERROR] The demo engine failed to run.', 'out-warn');
                } finally {
                    button.disabled = false;
                }
            });
        }
    }

    // --- Home page: the console ---

    function setupConsole() {
        const trigger = document.getElementById('terminal-trigger');
        const panel = document.getElementById('terminal-window');
        const close = document.getElementById('terminal-close');
        const input = document.getElementById('terminal-input');
        const log = document.getElementById('terminal-output');
        if (!trigger || !panel || !close || !input || !log) return;

        function setOpen(open) {
            panel.hidden = !open;
            trigger.setAttribute('aria-expanded', String(open));
            if (open) {
                loadEngine();
                input.focus();
            } else {
                trigger.focus();
            }
        }

        function addLine() {
            const line = document.createElement('div');
            log.appendChild(line);
            return line;
        }

        async function handle(raw) {
            const typed = raw.trim();
            if (!typed) return;

            const echo = addLine();
            const prompt = document.createElement('span');
            prompt.className = 'prompt';
            prompt.textContent = '> ';
            echo.append(prompt, typed);

            // The command word ignores case; what follows it is kept as typed.
            const space = typed.indexOf(' ');
            const word = (space === -1 ? typed : typed.slice(0, space)).toLowerCase();
            const rest = space === -1 ? '' : typed.slice(space + 1).trim();

            if (word === 'clear') {
                log.replaceChildren();
                return;
            }

            const line = addLine();
            if (word === 'help') {
                line.textContent = 'Available: GENKEY, VERIFY <token>, ENCRYPT <msg>, CLEAR';
            } else if (word === 'genkey') {
                showResult(line, await run('genkey', ''));
            } else if (word === 'verify' && rest) {
                showResult(line, await run('verify', rest));
            } else if (word === 'encrypt' && rest) {
                showResult(line, await run('encrypt', rest));
            } else if (word === 'verify' || word === 'encrypt') {
                showMessage(line, `USAGE: ${word.toUpperCase()} <${word === 'verify' ? 'token' : 'msg'}>`, 'out-warn');
            } else {
                showMessage(line, "UNKNOWN_COMMAND: Type 'help' for available security protocols.", 'out-warn');
            }
            log.scrollTop = log.scrollHeight;
        }

        trigger.addEventListener('click', () => setOpen(panel.hidden));
        close.addEventListener('click', () => setOpen(false));
        panel.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') setOpen(false);
        });
        input.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter') return;
            const value = input.value;
            input.value = '';
            handle(value).catch(() => {
                showMessage(addLine(), '[ERROR] The demo engine failed to run.', 'out-warn');
            });
        });
    }

    // --- Not-found page: a made-up trace id, for show ---

    function setupTraceId() {
        const el = document.getElementById('trace-id');
        if (!el) return;
        const bytes = crypto.getRandomValues(new Uint8Array(5));
        el.textContent = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    }

    setupPostFilter();
    setupCopyButtons();
    setupReadingProgress();
    setupDecrypt();
    setupPlaygrounds();
    setupConsole();
    setupTraceId();
})();
