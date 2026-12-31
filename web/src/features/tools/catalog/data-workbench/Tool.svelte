<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import { t, type InterpolationParams } from '../../../../lib/i18n/index.svelte';
  import { decodeTextFile } from '../../../../lib/text-file';
  import { cssVars } from '../../../../lib/actions/cssVars';
  import { Button, Checkbox, CopyButton, Select } from '../../../../ui';
  import {
    column,
    encodeSheet,
    MAX_BYTES,
    MAX_CELLS,
    MAX_COLS,
    MAX_ROWS,
    normalize,
    sortRows,
    totals,
    type Sheet,
  } from './table';
  import type { Suggestion } from './infer';
  import type { Answer, Job } from './worker';
  import '../../instruments.css';

  const tr = (key: string, params?: InterpolationParams) => t(key, params, 'tool:data-workbench');
  const blank = () => Array.from({ length: 12 }, () => Array<string>(6).fill(''));
  const sample = () =>
    ['beijing', 'shanghai', 'guangzhou', 'shenzhen', 'hangzhou', 'chengdu'].map((city, i) => [
      `server-${city}-00${i + 1}.local`,
      i ? '' : 'Beijing',
      i ? '' : '001',
    ]);
  const PAGE = 40;
  type Snapshot = { sheet: Sheet; header: boolean };
  const history: Snapshot[] = [],
    future: Snapshot[] = [];
  let sheet = $state.raw<Sheet>(blank());
  let undoCount = $state(0),
    redoCount = $state(0);
  let r = $state(0),
    c = $state(0),
    endR = $state(0),
    endC = $state(0);
  let panel = $state(''),
    action = $state('clean'),
    format = $state('auto'),
    output = $state('csv');
  let raw = $state(''),
    key = $state(''),
    replacement = $state(''),
    sep = $state(','),
    padding = $state(3);
  let regex = $state(false),
    header = $state(false),
    query = $state(''),
    filterCol = $state(0);
  let busy = $state(false),
    issue = $state(''),
    notice = $state(''),
    page = $state(0);
  let widths = $state<number[]>([]),
    editor: HTMLTextAreaElement,
    file: HTMLInputElement;
  let grid = $state<HTMLDivElement>()!;
  let resizing: { x: number; col: number; width: number } | undefined;
  let selecting = false,
    worker: Worker | undefined,
    timer: number | undefined,
    epoch = 0;
  let suggestions = $state.raw<Suggestion[]>([]),
    rule = $state('0');
  const preview = $derived(suggestions[+rule]);
  const start = $derived(header ? 1 : 0);
  const left = $derived(Math.min(c, endC)),
    right = $derived(Math.max(c, endC));
  const top = $derived(Math.min(r, endR)),
    bottom = $derived(Math.max(r, endR));
  const width = $derived(sheet[0].length);
  const filtered = $derived(
    sheet
      .map((_, i) => i)
      .filter(
        (i) =>
          !query ||
          (i === 0 && header) ||
          sheet[i][filterCol]?.toLowerCase().includes(query.toLowerCase())
      )
  );
  const pages = $derived(Math.max(1, Math.ceil(filtered.length / PAGE)));
  const visible = $derived(filtered.slice(page * PAGE, (page + 1) * PAGE));
  const selection = $derived(
    filtered.filter((i) => i >= top && i <= bottom).map((i) => sheet[i].slice(left, right + 1))
  );
  const sum = $derived(totals(selection.flat()));
  function stepLabel(step: Suggestion['steps'][number]) {
    if (typeof step === 'string') return JSON.stringify(step);
    const { col, part, op } = step;
    const index = /^\[(#?)(-?\d+)\]$/.exec(part);
    let item = tr('column', { col });
    if (index) {
      const key =
        index[2] === '-1' ? (index[1] ? 'lastDigits' : 'lastPart') : index[1] ? 'digits' : 'part';
      item = tr(key, { col, n: index[2] });
    } else if (part === '[trim]') item += ' · ' + tr('clean');
    else if (part === '[***]') item += ' · ' + tr('mask');
    else if (part.includes('Y') || part === '[h:m:s]') item += ' → ' + part.slice(1, -1);
    else if (part) item += ' · ' + tr('slice', { range: part.slice(1, -1).replace(':', '–') });
    if (op.startsWith('0×')) return item + ' · ' + tr('padded', { n: op.slice(2) });
    return op ? item + ' · ' + tr(op === 'Aa' ? 'titleCase' : op === '↑' ? 'upper' : 'lower') : item;
  }
  const ruleChoices = $derived(
    suggestions.map((s, i) => ({ value: String(i), label: s.steps.map(stepLabel).join(' + ') }))
  );
  const autoCount = $derived(preview?.values.filter(Boolean).length ?? 0);
  const misses = $derived(
    preview
      ? sheet.slice(start).filter((row, i) => !row[c] && !preview.values[i] && row.some(Boolean)).length
      : 0
  );
  const editActions = ['insertRow', 'insertCol', 'removeRow', 'removeCol', 'transpose'];
  const transforms = [
    'clean',
    'upper',
    'lower',
    'empty',
    'repeat',
    'pad',
    'split',
    'join',
    'asc',
    'desc',
    'dedup',
    'find',
    'lookup',
  ];
  const exportFormats = ['csv', 'tsv', 'json', 'md'];
  const formats = ['auto', 'csv', 'tsv', 'json', 'fixed', 'lines'];
  const options = (values: string[]) =>
    values.map((value) => ({
      value,
      label: exportFormats.includes(value) ? value.toUpperCase() : tr(value),
    }));
  const widthAt = (i: number) => widths[i] ?? (i === 0 ? 260 : 165);

  function showColumn(col: number) {
    void tick().then(() => {
      const head = grid?.querySelectorAll('thead th')[col + 1];
      if (!head) return;
      const offset = head.getBoundingClientRect().left - grid.getBoundingClientRect().left;
      if (offset < 48) grid.scrollLeft += offset - 48;
      else if (offset + head.clientWidth > grid.clientWidth) {
        grid.scrollLeft += Math.min(offset - 48, offset + head.clientWidth - grid.clientWidth);
      }
    });
  }
  $effect(() => {
    if (!grid) return;
    const observer = new ResizeObserver(() => showColumn(c));
    observer.observe(grid);
    return () => observer.disconnect();
  });
  function invalidate() {
    epoch++;
    worker?.terminate();
    worker = undefined;
    clearTimeout(timer);
    busy = false;
    issue = notice = '';
    suggestions = [];
    rule = '0';
  }
  onDestroy(invalidate);
  function toggle(next: string) {
    invalidate();
    raw = '';
    panel = panel === next ? '' : next;
  }
  function jump(n: number) {
    page = Math.max(0, Math.min(pages - 1, n));
    if (grid) grid.scrollTop = 0;
  }
  function select(i: number, j: number, extend = false) {
    if (busy) return;
    if (preview && j !== c) invalidate();
    if (!extend) {
      r = i;
      c = j;
    }
    endR = i;
    endC = j;
  }
  function resetSelection(i: number, j: number) {
    query = '';
    filterCol = 0;
    select(Math.min(i, sheet.length - 1), Math.min(j, sheet[0].length - 1));
    jump(Math.floor(r / PAGE));
    showColumn(c);
  }
  function remember(stack: Snapshot[]) {
    stack.push({ sheet, header });
    let bytes = 0;
    for (let i = stack.length - 1; i >= 0; i--) {
      for (const row of stack[i].sheet) for (const cell of row) bytes += 8 + cell.length * 2;
      if (stack.length - i > 40 || bytes > 24 * 1024 * 1024) {
        stack.splice(0, i + 1);
        break;
      }
    }
  }
  function commit(rows: Sheet, i = r, j = c) {
    const next = normalize(rows);
    const previousPage = page;
    const scrollTop = grid?.scrollTop;
    invalidate();
    remember(history);
    future.length = 0;
    sheet = next;
    undoCount = history.length;
    redoCount = 0;
    resetSelection(i, j);
    if (grid && previousPage === page) grid.scrollTop = scrollTop;
  }
  function undo(back: boolean) {
    const source = back ? history : future;
    if (!source.length) return;
    invalidate();
    remember(back ? future : history);
    ({ sheet, header } = source.pop()!);
    undoCount = history.length;
    redoCount = future.length;
    resetSelection(0, 0);
  }
  function guarded(fn: () => void) {
    try {
      fn();
    } catch (e) {
      issue = tr(e instanceof Error && e.message === 'limit' ? 'limit' : 'wrong');
    }
  }
  function edit(value: string) {
    if (value === sheet[r][c] || busy || query) return;
    const rows = sheet.slice();
    rows[r] = rows[r].slice();
    rows[r][c] = value;
    guarded(() => commit(rows));
    editor.value = sheet[r][c];
  }
  function focusCell(initial?: string) {
    if (query || busy) return;
    editor.focus();
    editor.select();
    if (initial !== undefined) editor.value = initial;
  }
  function pasteRows(block: Sheet) {
    if (r + block.length > MAX_ROWS || c + block[0].length > MAX_COLS) throw Error('limit');
    const rows = sheet.slice();
    block.forEach((row, i) => {
      const dest = rows[r + i]?.slice() ?? Array<string>(c).fill('');
      row.forEach((s, j) => (dest[c + j] = s));
      rows[r + i] = dest;
    });
    commit(rows);
    endR = r + block.length - 1;
    endC = c + block[0].length - 1;
  }
  function paste(e: ClipboardEvent) {
    const text = e.clipboardData?.getData('text/plain');
    if (!text || query || busy || preview) return;
    e.preventDefault();
    const empty = !r && !c && !sheet.some((row) => row.some(Boolean));
    work({ type: 'parse', raw: text, format: text.includes('\t') ? 'tsv' : 'auto' }, (rows) => {
      if (empty) {
        const fill = rows[0].length < MAX_COLS && rows.length * (rows[0].length + 1) <= MAX_CELLS;
        commit(fill ? rows.map((row) => [...row, '']) : rows, 0, fill ? rows[0].length : 0);
      } else pasteRows(rows);
    });
  }
  function copy(e: ClipboardEvent) {
    if (!e.clipboardData || preview) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', encodeSheet(selection, 'tsv'));
  }
  function keyboard(e: KeyboardEvent) {
    if (busy || e.isComposing) return;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'a') {
      select(0, 0);
      select(sheet.length - 1, width - 1, true);
    } else if (mod && ['z', 'y'].includes(e.key.toLowerCase()))
      undo(!e.shiftKey && e.key.toLowerCase() === 'z');
    else if (mod) return;
    else if (e.key.startsWith('Arrow')) {
      const idx = filtered.indexOf(endR) + Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp');
      const col = endC + Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft');
      if (filtered[idx] !== undefined && col >= 0 && col < width) {
        select(filtered[idx], col, e.shiftKey);
        if (page !== Math.floor(idx / PAGE)) jump(Math.floor(idx / PAGE));
        void tick().then(() =>
          grid
            .querySelector(`[data-cell="${endR}-${endC}"]`)
            ?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        );
      }
    } else if (e.key === 'Enter' || e.key === 'F2') focusCell();
    else if ((e.key === 'Delete' || e.key === 'Backspace') && !query) {
      commit(
        sheet.map((row, i) =>
          i < top || i > bottom ? row : row.map((v, j) => (j >= left && j <= right ? '' : v))
        )
      );
    } else if (e.key.length === 1 && !e.altKey && !query) focusCell(e.key);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  /** 所有耗时解析和推导可随时终止，旧结果不能写回新表。 */
  function work(job: Job, accept?: (rows: Sheet) => void) {
    invalidate();
    busy = true;
    const id = epoch;
    function fail() {
      invalidate();
      issue = tr(job.type === 'replace' ? 'regexError' : job.type === 'infer' ? 'noMatch' : 'wrong');
    }
    try {
      worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      worker.onerror = () => {
        if (id === epoch) fail();
      };
      worker.onmessage = ({ data }: MessageEvent<Answer>) => {
        if (id !== epoch) return;
        invalidate();
        if ('error' in data) issue = tr(data.error);
        else if ('suggestions' in data) {
          suggestions = data.suggestions;
          showColumn(c);
          if (!suggestions.length) issue = tr('noMatch');
        } else guarded(() => accept?.(data.rows));
      };
      timer = window.setTimeout(fail, job.type === 'replace' && job.regex ? 1000 : 5000);
      worker.postMessage(job);
    } catch {
      fail();
    }
  }
  async function load(f?: File) {
    if (!f) return;
    invalidate();
    file.value = '';
    if (f.size > MAX_BYTES) {
      issue = tr('limit');
      return;
    }
    const id = epoch;
    busy = true;
    try {
      const text = decodeTextFile(new Uint8Array(await f.arrayBuffer()));
      if (id !== epoch) return;
      if (text === null) throw Error();
      raw = text;
    } catch {
      if (id === epoch) issue = tr('wrong');
    } finally {
      if (id === epoch) busy = false;
    }
  }
  function save() {
    const s = encodeSheet(
      filtered.map((i) => sheet[i]),
      output
    );
    const a = document.createElement('a');
    a.download = `table.${output}`;
    a.href = URL.createObjectURL(
      new Blob([output === 'csv' ? '\uFEFF' : '', s], { type: 'text/plain;charset=utf-8' })
    );
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  function lookup(data: Sheet) {
    if (data[0].length !== 2) throw Error('wrong');
    const map = new Map<string, string | undefined>();
    for (const [k, v] of data) if (k) map.set(k, map.has(k) ? undefined : v);
    let unmatched = 0,
      remaining = MAX_BYTES;
    const rows = sheet.map((row, i) => {
      const v = i < start ? '' : map.get(row[c]);
      if (v === undefined) unmatched++;
      remaining -= v?.length ?? 0;
      if (remaining < 0) throw Error('limit');
      return [...row, v ?? ''];
    });
    commit(rows, r, width);
    notice = tr('lookupResult', { n: unmatched });
  }
  function replaceColumns(row: string[], at: number, count: number, ...fields: string[]) {
    return [...row.slice(0, at), ...fields, ...row.slice(at + count)];
  }
  function change(op: string) {
    if (query || busy) return;
    invalidate();
    let rows = sheet.slice(),
      nextC = c,
      nextR = r;
    const delimiter = sep === '\\t' ? '\t' : sep;
    const body = sheet.slice(start);
    switch (op) {
      case 'insertRow':
        rows.splice(++nextR, 0, Array<string>(width).fill(''));
        break;
      case 'insertCol':
        rows = rows.map((row) => replaceColumns(row, c + 1, 0, ''));
        nextC++;
        break;
      case 'removeRow':
        rows.splice(top, bottom - top + 1);
        if (!rows.length) rows = [Array<string>(width).fill('')];
        break;
      case 'removeCol':
        rows = rows.map((row) => replaceColumns(row, left, right - left + 1));
        break;
      case 'transpose':
        if (sheet.length > MAX_COLS) throw Error('limit');
        rows = sheet[0].map((_, j) => sheet.map((row) => row[j]));
        nextR = nextC = 0;
        break;
      case 'asc':
      case 'desc':
        rows = rows.slice(0, start).concat(sortRows(body, c, op === 'desc'));
        break;
      case 'dedup': {
        const seen = new Set<string>();
        rows = rows.filter((row, i) => {
          if (i < start) return true;
          const sig = JSON.stringify(row.slice(left, right + 1));
          if (seen.has(sig)) return false;
          seen.add(sig);
          return true;
        });
        break;
      }
      case 'lookup':
        work({ type: 'parse', raw, format: 'auto' }, lookup);
        return;
      case 'find':
        work(
          { type: 'replace', rows: body, left, right, search: key, replace: replacement, regex },
          (out) => commit([...sheet.slice(0, start), ...out])
        );
        return;
      case 'split': {
        const chunks = body.map((row) => row[c].split(delimiter, MAX_COLS + 1));
        const n = Math.max(1, ...chunks.map((chunk) => chunk.length));
        if (width + n > MAX_COLS || (width + n) * rows.length > MAX_CELLS) throw Error('limit');
        rows = rows.map((row, i) =>
          replaceColumns(
            row,
            c + 1,
            0,
            ...Array.from({ length: n }, (_, j) => chunks[i - start]?.[j] ?? '')
          )
        );
        nextC++;
        break;
      }
      case 'join':
        if (left === right) {
          issue = tr('chooseCols');
          return;
        }
        if (delimiter.length * rows.length * (right - left) > MAX_BYTES) throw Error('limit');
        rows = rows.map((row) =>
          replaceColumns(row, right + 1, 0, row.slice(left, right + 1).join(delimiter))
        );
        nextC = right + 1;
        break;
      default: {
        const last: string[] = [];
        let budget = MAX_BYTES;
        rows = rows.map((row, i) =>
          i < start
            ? row
            : row.map((v, j) => {
                if (j < left || j > right) return v;
                if (op === 'clean') return v.trim();
                if (op === 'upper') return v.toUpperCase();
                if (op === 'lower') return v.toLowerCase();
                if (op === 'pad') return /^\d+$/.test(v) ? v.padStart(padding, '0') : v;
                if (op === 'empty' || op === 'repeat') {
                  if (v) last[j] = v;
                  const value = v || (op === 'empty' ? replacement : (last[j] ?? ''));
                  budget -= value.length;
                  if (budget < 0) throw Error('limit');
                  return value;
                }
                return v;
              })
        );
      }
    }
    commit(rows, nextR, nextC);
  }
</script>

<svelte:window
  onpaste={(e) => {
    if (e.target === document.body) paste(e);
  }}
  onpointerup={() => {
    resizing = undefined;
    selecting = false;
  }}
  onpointercancel={() => {
    resizing = undefined;
    selecting = false;
  }}
  onpointermove={(e) => {
    if (resizing)
      widths[resizing.col] = Math.min(800, Math.max(84, resizing.width + e.clientX - resizing.x));
  }}
/>
<div class="instrument" aria-busy={busy}>
  <input
    hidden
    type="file"
    accept=".txt,.json,.csv,.tsv"
    bind:this={file}
    onchange={() => load(file.files?.[0])}
  />
  <div class="rail">
    <Button size="sm" icon="upload" onclick={() => toggle('import')}>{tr('import')}</Button>
    <Button
      size="sm"
      variant="ghost"
      onclick={() => {
        toggle('');
        commit(sample(), 0, 1);
        header = false;
      }}>{tr('sample')}</Button
    >
    <Button
      size="sm"
      variant="ghost"
      onclick={() => {
        toggle('');
        commit(blank(), 0, 0);
        header = false;
      }}>{tr('blank')}</Button
    >
    <Button size="sm" disabled={!undoCount} onclick={() => undo(true)}>{tr('undo')}</Button>
    <Button size="sm" disabled={!redoCount} onclick={() => undo(false)}>{tr('redo')}</Button>
    <span class="push"></span>
    <CopyButton text={preview ? '' : encodeSheet(selection, 'tsv')} label={tr('copy')} />
    <Button size="sm" icon="download" disabled={!!preview} onclick={() => toggle('export')}
      >{tr('export')}</Button
    >
  </div>
  {#if panel === 'import'}
    <textarea
      class="entry"
      bind:value={raw}
      aria-label={tr('paste')}
      placeholder={tr('paste')}
      disabled={busy}
    ></textarea>
    <div class="rail">
      <Button size="sm" onclick={() => file.click()}>{tr('fromFile')}</Button>
      <Select inline bind:value={format} options={options(formats)} ariaLabel={tr('format')} />
      <Button
        size="sm"
        variant="primary"
        disabled={!raw || busy}
        onclick={() =>
          work({ type: 'parse', raw, format }, (rows) => {
            commit(rows, 0, 0);
            toggle('');
          })}>{tr('replaceSheet')}</Button
      >
      <Button size="sm" variant="ghost" onclick={() => toggle('')}>{tr('cancel')}</Button>
    </div>
  {:else if panel === 'export'}
    <div class="rail subrail">
      <Select inline bind:value={output} options={options(exportFormats)} ariaLabel={tr('format')} />
      <Button size="sm" disabled={!filtered.length || !!preview} variant="primary" onclick={save}
        >{tr('export')} {output.toUpperCase()}</Button
      >
      <span class="tally">{tr('safe')}</span>
    </div>
  {/if}
  <div class="rail">
    <Button
      size="sm"
      variant="primary"
      icon="sparkles"
      disabled={busy || !!query}
      title={tr('exampleHint')}
      onclick={() => work({ type: 'infer', rows: sheet.slice(start), col: c })}>{tr('fill')}</Button
    >
    {#each ['edit', 'text', 'filter'] as tab}
      <button type="button" class="toolpick" aria-pressed={panel === tab} onclick={() => toggle(tab)}
        >{tr(tab)}</button
      >
    {/each}
    <span class="push"></span>
    <Checkbox
      checked={header}
      label={tr('header')}
      disabled={busy || !!query}
      onchange={(v) => {
        invalidate();
        header = v;
      }}
    />
  </div>
  {#if panel === 'edit'}
    <div class="rail subrail">
      {#each editActions as op}<Button
          size="sm"
          disabled={busy || !!query}
          onclick={() => guarded(() => change(op))}>{tr(op)}</Button
        >{/each}
    </div>
  {:else if panel === 'text'}
    <div class="rail subrail">
      <Select
        inline
        bind:value={action}
        options={options(transforms)}
        ariaLabel={tr('text')}
        disabled={busy}
      />
      {#if action === 'split' || action === 'join'}<label
          >{tr('sep')}<input size="4" maxlength="32" bind:value={sep} /></label
        >{/if}
      {#if action === 'pad'}<label
          >{tr('width')}<input type="number" min="1" max="128" bind:value={padding} /></label
        >{/if}
      {#if action === 'find'}<input
          aria-label={tr('query')}
          placeholder={tr('query')}
          bind:value={key}
        /><Checkbox bind:checked={regex} label={tr('regex')} />{/if}
      {#if action === 'find' || action === 'empty'}<input
          aria-label={tr('replace')}
          placeholder={tr('replace')}
          bind:value={replacement}
        />{/if}
      {#if action === 'lookup'}<textarea
          class="entry"
          bind:value={raw}
          aria-label={tr('lookupHint')}
          placeholder={tr('lookupHint')}
        ></textarea>{/if}
      <Button
        size="sm"
        variant="primary"
        disabled={!!query ||
          busy ||
          (action === 'find' && !key) ||
          (action === 'pad' && !(padding >= 1 && padding <= 128)) ||
          (action === 'split' && !sep) ||
          (action === 'lookup' && !raw)}
        onclick={() => guarded(() => change(action))}
        >{tr('confirm')} · {column(left)}{right !== left ? `:${column(right)}` : ''}</Button
      >
    </div>
  {/if}
  {#if panel === 'filter' || query}
    <div class="rail">
      <span class="mono">{column(query ? filterCol : c)}</span><input
        class="stretch"
        aria-label={tr('filter')}
        placeholder={tr('filter')}
        value={query}
        oninput={(e) => {
          invalidate();
          if (!query) filterCol = c;
          query = e.currentTarget.value;
          page = 0;
        }}
      />
      <Button
        size="sm"
        onclick={() => {
          query = '';
          page = 0;
          toggle('');
        }}>{tr('all')}</Button
      >
      {#if query}<span class="tally">{tr('filtered')}</span>{/if}
    </div>
  {/if}
  {#if busy}<div class="rail" role="status">
      {tr('busy')}
      <Button size="sm" onclick={invalidate}>{tr('cancel')}</Button>
    </div>{/if}
  {#if preview}
    <div class="rail subrail preview">
      {#if ruleChoices.length > 1}<Select
          inline
          bind:value={rule}
          ariaLabel={tr('rule')}
          options={ruleChoices}
        />{:else}<span class="tally">{ruleChoices[0].label}</span>{/if}
      {#if suggestions.length > 1}<span>{tr('ambiguous')}</span>{/if}
      {#if misses}<span>{tr('missing', { n: misses })}</span>{/if}
      <Button
        size="sm"
        variant="primary"
        onclick={() =>
          guarded(() =>
            commit(
              sheet.map((row, i) => {
                const v = preview.values[i - start];
                return v && !row[c] ? replaceColumns(row, c, 1, v) : row;
              })
            )
          )}>{tr('apply', { n: autoCount })}</Button
      >
      <Button size="sm" onclick={invalidate}>{tr('cancel')}</Button>
    </div>
  {/if}
  {#if issue}<p class="issue" role="alert">{issue}</p>{/if}
  {#if notice}<p role="status">{notice}</p>{/if}
  <div class="rail">
    <span class="mono coord"
      >{column(c)}{r + 1}{#if r !== endR || c !== endC}:{column(endC)}{endR + 1}{/if}</span
    >
    <textarea
      rows="1"
      class="stretch edit"
      bind:this={editor}
      aria-label={tr('cell')}
      value={sheet[r][c]}
      disabled={busy || !!query}
      onblur={(e) => edit(e.currentTarget.value)}
      onkeydown={(e) => {
        if (e.isComposing) return;
        if (e.key === 'Escape') {
          editor.value = sheet[r][c];
          grid.focus();
        }
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          grid.focus();
          if (sheet[r][c] && sheet.some((row) => !row[c] && row.some(Boolean)))
            work({ type: 'infer', rows: sheet.slice(start), col: c });
        }
      }}
    ></textarea>
    <Button
      size="sm"
      icon="plus"
      disabled={!!query || busy}
      onclick={() => guarded(() => change('insertCol'))}>{tr('insertCol')}</Button
    >
  </div>
  <div
    class="sheet well"
    tabindex="0"
    role="grid"
    aria-label={tr('name')}
    aria-rowcount={sheet.length}
    aria-colcount={width}
    bind:this={grid}
    onkeydown={keyboard}
    onpaste={paste}
    oncopy={copy}
  >
    <table>
      <thead
        ><tr
          ><th class="corner"
            ><button
              type="button"
              aria-label={tr('rows', { r: sheet.length, c: width })}
              onclick={() => {
                select(0, 0);
                select(sheet.length - 1, width - 1, true);
              }}>▦</button
            ></th
          >
          {#each sheet[0] as _, j}
            <th use:cssVars={{ cw: `${widthAt(j)}px` }} class:active={j >= left && j <= right}>
              <button
                type="button"
                onclick={(e) => {
                  if (!e.shiftKey) select(0, j);
                  select(sheet.length - 1, j, true);
                  grid.focus();
                }}>{column(j)}</button
              >
              <button
                class="handle"
                type="button"
                aria-label={`${tr('resize')} ${column(j)}`}
                onkeydown={(e) => {
                  if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
                    e.stopPropagation();
                    widths[j] = Math.min(
                      800,
                      Math.max(84, widthAt(j) + (e.key === 'ArrowLeft' ? -10 : 10))
                    );
                  }
                }}
                onpointerdown={(e) => {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  resizing = { col: j, x: e.clientX, width: widthAt(j) };
                }}
              ></button>
            </th>
          {/each}
        </tr></thead
      >
      <tbody>
        {#each visible as i (i)}
          <tr class:header={header && i === 0} aria-rowindex={i + 1}>
            <th class:active={i >= top && i <= bottom}
              ><button
                type="button"
                onclick={() => {
                  select(i, 0);
                  select(i, width - 1, true);
                  grid.focus();
                }}>{i + 1}</button
              ></th
            >
            {#each sheet[i] as value, j}
              {@const selected = i >= top && i <= bottom && j >= left && j <= right}
              {@const guess = j === c && preview?.values[i - start]}
              <td
                class:chosen={selected}
                class:cursor={r === i && c === j}
                class:predicted={guess}
                use:cssVars={{ cw: `${widthAt(j)}px` }}
              >
                <button
                  type="button"
                  tabindex="-1"
                  data-cell="{i}-{j}"
                  aria-label="{column(j)}{i + 1} {guess || value}"
                  title={guess || value}
                  onpointerdown={(e) => {
                    if (e.button === 0) {
                      editor.blur();
                      select(i, j, e.shiftKey);
                      selecting = e.pointerType === 'mouse';
                      grid.focus({ preventScroll: true });
                      e.preventDefault();
                    }
                  }}
                  onpointerenter={(e) => {
                    if (selecting && e.buttons === 1) select(i, j, true);
                  }}
                  onclick={(e) => {
                    if (e.detail === 0) select(i, j);
                  }}
                  ondblclick={() => focusCell()}>{guess || value}</button
                >
              </td>
            {/each}
          </tr>
        {/each}
      </tbody>
    </table>
    {#if !visible.length}<p>{tr('noData')}</p>{/if}
  </div>
  <div class="rail tally">
    <span>{tr('rows', { r: filtered.length, c: width })}</span>
    {#if sum.count}<span>{tr('count')} {sum.count} · {tr('sum')} {sum.sum}</span>{/if}
    {#if pages > 1}<span class="push"></span><Button
        size="sm"
        disabled={!page}
        onclick={() => jump(page - 1)}>{tr('first')}</Button
      >{tr('page', { n: page + 1, total: pages })}<Button
        size="sm"
        disabled={page + 1 >= pages}
        onclick={() => jump(page + 1)}>{tr('next')}</Button
      >{/if}
  </div>
</div>

<style>
  .sheet {
    max-height: 51dvh;
    overflow: auto;
    overscroll-behavior: contain;
    user-select: none;
  }
  table {
    border-spacing: 0;
    width: 100%;
  }
  th,
  td {
    position: relative;
    padding: 0;
    border-right: 1px solid var(--hairline);
    border-bottom: 1px solid var(--hairline);
    min-width: var(--cw, 3rem);
    max-width: var(--cw, 3rem);
  }
  th {
    background: var(--plate-raised);
    position: sticky;
    z-index: 1;
    color: var(--ink-2);
    font: 500 var(--text-xs) var(--font-mono);
  }
  thead th {
    top: 0;
    z-index: 2;
  }
  tbody th,
  .corner {
    left: 0;
    width: 3rem;
  }
  .corner {
    z-index: 3;
  }
  th.active {
    color: var(--mint);
    background: color-mix(in srgb, var(--mint) 13%, var(--plate));
  }
  td {
    background: var(--glass-2);
  }
  .header td {
    font-weight: 650;
    background: var(--plate-raised);
  }
  table button {
    width: 100%;
    border: none;
    background: none;
    height: 2.05rem;
    color: inherit;
    padding: 0 0.6rem;
    font: inherit;
  }
  td button {
    text-align: left;
    white-space: pre;
    overflow: hidden;
    text-overflow: ellipsis;
    vertical-align: middle;
  }
  th .handle {
    padding: 0;
    position: absolute;
    inset: 0 -3px 0 auto;
    width: 9px;
    cursor: col-resize;
    touch-action: none;
  }
  .handle:hover {
    background: var(--mint-soft);
  }
  td.chosen {
    background: var(--mint-soft);
  }
  td.cursor {
    box-shadow: inset 0 0 0 2px var(--mint);
  }
  .preview,
  td.predicted {
    color: var(--amber);
  }
  td.predicted {
    background: var(--amber-soft);
  }
  .coord {
    color: var(--mint);
    min-width: 3rem;
    text-align: center;
  }
  .edit {
    resize: vertical;
    min-height: 2.25rem;
  }
  .sheet p {
    padding: 1rem;
  }
</style>
