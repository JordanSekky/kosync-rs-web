import { A } from "@solidjs/router";
import {
  createEffect,
  createMemo,
  createResource,
  createSignal,
  createUniqueId,
  For,
  Match,
  on,
  onMount,
  Show,
  Switch
} from "solid-js";
import { type BookResponse, copyProgress, listBooks, type ProgressEntryResponse } from "~/client";
import { unwrap } from "~/lib/api";
import { bookLabel, formatPercent, shortHash } from "~/lib/format";
import { levenshtein } from "~/lib/levenshtein";
import { latestOf } from "~/lib/resource";
import { ErrorAlert } from "./Feedback";
import Icon from "./Icon";

/**
 * A button that copies an entry's position to another document, for when a
 * book's hash changed. The dialog is only mounted while it is open.
 */
export default function CopyProgressButton(props: {
  entry: ProgressEntryResponse;
  /** Called with the new entry once the copy is recorded */
  onCopied?: (copy: ProgressEntryResponse) => void;
}) {
  const [open, setOpen] = createSignal(false);

  return (
    <>
      <button
        type="button"
        class="btn btn-ghost btn-xs"
        title="Copy this position to another document"
        onClick={() => setOpen(true)}
      >
        <Icon name="copy" class="size-4" />
        <span class="sr-only">Copy to another document</span>
      </button>
      <Show when={open()}>
        <CopyProgressDialog entry={props.entry} onCopied={props.onCopied} onClose={() => setOpen(false)} />
      </Show>
    </>
  );
}

function CopyProgressDialog(props: {
  entry: ProgressEntryResponse;
  onCopied?: (copy: ProgressEntryResponse) => void;
  onClose: () => void;
}) {
  let dialog!: HTMLDialogElement;
  onMount(() => dialog.showModal());

  const inputId = createUniqueId();
  const listId = createUniqueId();
  let list!: HTMLUListElement;

  const [target, setTarget] = createSignal("");
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<unknown>();
  const [copied, setCopied] = createSignal<ProgressEntryResponse>();

  // Every known document, to suggest and to name the one typed in
  const [books] = createResource(async () => (await unwrap(listBooks())).books);
  const document = () => target().trim();
  const match = createMemo(() => latestOf(books)?.find(book => book.document === document()));

  // Closest file name first: a changed hash is usually the same file, renamed or
  // re-downloaded. Books without a filename are compared by their label, and
  // the source itself goes last since it trivially matches. The sort is
  // stable, so ties keep the server's most-recent-first order.
  const suggestions = createMemo(() => {
    const name = (book: { filename?: string | null; title?: string | null; document: string }) =>
      (book.filename ?? bookLabel(book)).toLowerCase();
    const source = name(props.entry);
    return (latestOf(books) ?? [])
      .map(book => ({
        book,
        distance: book.document === props.entry.document ? Infinity : levenshtein(source, name(book))
      }))
      .sort((a, b) => a.distance - b.distance)
      .map(({ book }) => book);
  });

  // What is typed narrows the list, unless it is a book that was picked, so
  // the alternatives stay in view
  const shown = createMemo(() => {
    const query = document().toLowerCase();
    if (!query || match()) return suggestions();
    return suggestions().filter(book =>
      [book.title, book.authors, book.filename, book.document].some(field => field?.toLowerCase().includes(query))
    );
  });

  // The row the arrow keys are on; -1 for none
  const [highlight, setHighlight] = createSignal(-1);
  createEffect(on(shown, () => setHighlight(-1)));

  function pick(book: BookResponse) {
    setTarget(book.document);
    setHighlight(-1);
  }

  function onKeyDown(event: KeyboardEvent) {
    const count = shown().length;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (count === 0) return;
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = (highlight() + step + count) % count;
      setHighlight(next);
      list.querySelectorAll("[role=option]")[next]?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter" && highlight() >= 0) {
      // Picks the highlighted row rather than submitting
      event.preventDefault();
      pick(shown()[highlight()]);
    }
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!document() || saving()) return;
    setSaving(true);
    setError(undefined);
    try {
      const copy = await unwrap(
        copyProgress({ path: { id: props.entry.id }, body: { document: document() } })
      );
      setCopied(copy);
      props.onCopied?.(copy);
    } catch (e) {
      setError(e);
    } finally {
      setSaving(false);
    }
  }

  return (
    <dialog ref={dialog} class="modal" onClose={() => props.onClose()}>
      <div class="modal-box max-w-lg">
        <h3 class="text-lg font-semibold">Copy progress to another document</h3>

        <div class="bg-base-200 mt-4 space-y-1 rounded-box p-3 text-sm">
          <p>
            <span class="font-medium">{props.entry.username}</span> in{" "}
            <span class="font-medium">{bookLabel(props.entry)}</span> at{" "}
            <span class="tabular-nums">{formatPercent(props.entry.percentage)}</span>, from {props.entry.device}
          </p>
          <p class="text-base-content/60 truncate font-mono text-xs" title={props.entry.progress}>
            {props.entry.document} · {props.entry.progress}
          </p>
        </div>

        <Switch>
          <Match when={copied()}>
            {copy => (
              <div class="mt-4 space-y-4">
                <div role="status" class="alert alert-success alert-soft">
                  <span>
                    Copied. KOReader moves to {formatPercent(copy().percentage)} the next time it pulls{" "}
                    <span class="font-medium">{bookLabel(copy())}</span> for {copy().username}.
                  </span>
                </div>
                <div class="modal-action">
                  <A href={`/books/${encodeURIComponent(copy().document)}`} class="btn" onClick={() => dialog.close()}>
                    Open book
                  </A>
                  <button type="button" class="btn btn-primary" onClick={() => dialog.close()}>
                    Done
                  </button>
                </div>
              </div>
            )}
          </Match>
          <Match when={true}>
            <form class="mt-4 space-y-3" onSubmit={submit}>
              <fieldset class="fieldset">
                <label class="fieldset-legend" for={inputId}>
                  Target document hash
                </label>
                <label class="input w-full">
                  <Icon name="search" class="size-4 opacity-50" />
                  <input
                    id={inputId}
                    class="grow font-mono"
                    role="combobox"
                    aria-controls={listId}
                    aria-expanded="true"
                    aria-activedescendant={highlight() >= 0 ? `${listId}-${highlight()}` : undefined}
                    placeholder="Search known books, or paste a hash"
                    autocomplete="off"
                    spellcheck={false}
                    required
                    value={target()}
                    onInput={event => setTarget(event.currentTarget.value)}
                    onKeyDown={onKeyDown}
                  />
                  <Show when={target()}>
                    <button
                      type="button"
                      class="btn btn-ghost btn-circle btn-xs"
                      title="Clear"
                      onClick={() => setTarget("")}
                    >
                      <Icon name="close" class="size-4" />
                    </button>
                  </Show>
                </label>

                <div class="border-base-300 mt-1 max-h-72 overflow-y-auto rounded-box border">
                  <Switch>
                    <Match when={books.loading && !latestOf(books)}>
                      <div class="text-base-content/60 flex items-center gap-2 p-3 text-sm">
                        <span class="loading loading-spinner loading-xs" /> Loading books
                      </div>
                    </Match>
                    <Match when={shown().length === 0}>
                      <p class="text-base-content/60 p-3 text-sm">
                        No known book matches. The text is used as the hash, as typed.
                      </p>
                    </Match>
                    <Match when={true}>
                      <ul ref={list} id={listId} role="listbox" class="menu w-full gap-0.5 p-1">
                        <For each={shown()}>
                          {(book, index) => {
                            const isSource = () => book.document === props.entry.document;
                            const selected = () => book.document === document();
                            return (
                              <li role="option" id={`${listId}-${index()}`} aria-selected={selected()}>
                                <button
                                  type="button"
                                  tabIndex={-1}
                                  class="flex items-center gap-3"
                                  classList={{
                                    "menu-active": selected(),
                                    "menu-focus": !selected() && highlight() === index(),
                                    "border-primary/40 border border-dashed": isSource() && !selected()
                                  }}
                                  onClick={() => pick(book)}
                                  onMouseMove={() => setHighlight(index())}
                                >
                                  <div class="min-w-0 flex-1">
                                    <div class="flex items-center gap-2">
                                      <span class="truncate font-medium">{bookLabel(book)}</span>
                                      <Show when={isSource()}>
                                        <span class="badge badge-primary badge-soft badge-sm shrink-0">Source</span>
                                      </Show>
                                    </div>
                                    <div class="truncate text-xs opacity-60">
                                      <Show when={book.filename && book.filename !== bookLabel(book)}>
                                        {book.filename} ·{" "}
                                      </Show>
                                      <span class="font-mono">{shortHash(book.document)}</span>
                                      <Show when={isSource()}> · copying from here</Show>
                                    </div>
                                  </div>
                                  <span class="shrink-0 text-xs tabular-nums opacity-60">
                                    {book.reader_count} {book.reader_count === 1 ? "reader" : "readers"}
                                  </span>
                                </button>
                              </li>
                            );
                          }}
                        </For>
                      </ul>
                    </Match>
                  </Switch>
                </div>

                <p class="label text-wrap empty:hidden">
                  <Switch>
                    <Match when={document() === props.entry.document}>
                      This is the same document: its position goes back to this entry's.
                    </Match>
                    <Match when={document() && !match() && /^[0-9a-f]{32}$/i.test(document())}>
                      No history for this hash yet. That is fine for a file never synced.
                    </Match>
                  </Switch>
                </p>
              </fieldset>

              <Show when={error()}>{e => <ErrorAlert error={e()} />}</Show>

              <div class="modal-action">
                <button type="button" class="btn" onClick={() => dialog.close()}>
                  Cancel
                </button>
                <button type="submit" class="btn btn-primary" disabled={!document() || saving()}>
                  <Show when={saving()}>
                    <span class="loading loading-spinner loading-sm" />
                  </Show>
                  Copy
                </button>
              </div>
            </form>
          </Match>
        </Switch>
      </div>
      <form method="dialog" class="modal-backdrop">
        <button type="submit">close</button>
      </form>
    </dialog>
  );
}
