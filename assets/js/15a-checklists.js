  // ===========================================================================
  // CHECKLISTS
  // ===========================================================================
  // Rich text: <ul class="checklist"> whose finished items carry data-checked. The box is drawn by
  // CSS in the list margin, so it is never part of the text. Plain text uses the characters
  // "☐ " / "☑ ", and Markdown uses its own "- [ ] " syntax.

  const PLAIN_BOX_RE = /^(\s*)([☐☑]) ?/;
  const SOURCE_ITEM_RE = /^(\s*)([☐☑]|[-+*] \[[ xX]\]) (.*)$/;

  // Goes through the browser so undo works; falls back to a direct edit.
  function replaceSourceRange(start, end, text) {
    const area = el.markdownSource;
    area.setSelectionRange(start, end);
    const done = text ? document.execCommand('insertText', false, text) : (start === end || document.execCommand('delete'));
    if (!done) {
      area.setRangeText(text, start, end, 'end');
      area.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  function runSourceChecklist() {
    const area = el.markdownSource, markdown = isMarkdownTab();
    area.focus();
    const range = markdownSelectedLineRange(), caretFromEnd = range.end - area.selectionEnd, collapsed = area.selectionStart === area.selectionEnd;
    const item = markdown ? /^(\s*)[-+*] \[[ xX]\] ?/ : PLAIN_BOX_RE, box = markdown ? '- [ ] ' : '☐ ';
    const lines = range.text.split('\n'), filled = lines.filter(line => line.trim());
    const remove = filled.length > 0 && filled.every(line => item.test(line));
    const text = lines.map(line => {
      if (!line.trim() && lines.length > 1) return line;
      if (remove) return line.replace(item, '$1');
      if (item.test(line)) return line;
      return line.replace(markdown ? /^(\s*)(?:[-+*]\s+|\d+[.)]\s+)?/ : /^(\s*)/, `$1${box}`);
    }).join('\n');
    replaceSourceRange(range.start, range.end, text);
    const end = range.start + text.length;
    if (collapsed) { const caret = Math.max(range.start, end - Math.max(0, caretFromEnd)); area.setSelectionRange(caret, caret); }
    else area.setSelectionRange(range.start, end);
  }

  function selectedLists() {
    const sel = getSelection();
    if (!sel?.rangeCount) return [];
    const range = sel.getRangeAt(0);
    return [...el.editor.querySelectorAll('ul')].filter(list => range.intersectsNode(list));
  }

  function markChecklists(lists) {
    for (const list of lists) list.classList.add('checklist');
    normalizeChecklists();
  }

  // Indenting makes the browser create a plain nested list; keep it a checklist.
  function normalizeChecklists() {
    el.editor.querySelectorAll('ul.checklist ul:not(.checklist)').forEach(list => list.classList.add('checklist'));
  }

  function runChecklist() {
    if (!requireActiveDocument()) return;
    if (isSourceTab()) { if (!isMarkdownTab() || isMarkdownEditing()) runSourceChecklist(); return; }
    const pending = pendingRichListSelection;
    el.editor.focus();
    if (pending && el.editor.contains(pending.commonAncestorContainer)) {
      const sel = getSelection();
      sel.removeAllRanges(); sel.addRange(pending);
    }
    const lists = selectedLists();
    if (lists.length) {
      pendingRichListSelection = null;
      const off = lists.some(list => list.classList.contains('checklist'));
      withRichUndo(() => off ? checklistToLines() : markChecklists(selectedLists()));   // or bullets to checklist
      markDirtyFromEditor();
      return;
    }
    runRichListCommand('insertUnorderedList');
    markChecklists(selectedLists());
    markDirtyFromEditor();
  }

  // Done by hand because the browser would bake the ticked look into the text as formatting.
  function checklistToLines() {
    const range = getSelection().getRangeAt(0), { startContainer, startOffset, endContainer, endOffset } = range;
    const items = [...el.editor.querySelectorAll('ul.checklist > li')].filter(item => range.intersectsNode(item));
    for (const item of items) {
      let list = item.parentElement;
      const line = document.createElement('div');
      line.append(...item.childNodes);
      if (!line.childNodes.length) line.append(document.createElement('br'));
      if (item.nextSibling) {
        const rest = list.cloneNode(false);
        while (item.nextSibling) rest.append(item.nextSibling);
        list.after(rest);
      }
      // Lift the line out of nested lists as well, splitting them around it.
      list.after(line);
      item.remove();
      for (let outer = line.parentElement; outer?.tagName === 'UL' || outer?.tagName === 'LI'; outer = line.parentElement) {
        const rest = outer.cloneNode(false);
        rest.removeAttribute('data-checked');
        while (line.nextSibling) rest.append(line.nextSibling);
        if (rest.childNodes.length) outer.after(rest);
        outer.after(line);
        if (!outer.childNodes.length) outer.remove();
      }
      if (!list.childNodes.length) list.remove();
    }
    const at = (node, offset) => node.isConnected ? [node, Math.min(offset, node.nodeType === Node.TEXT_NODE ? node.length : node.childNodes.length)] : [el.editor, 0];
    const next = document.createRange(), sel = getSelection();
    next.setStart(...at(startContainer, startOffset)); next.setEnd(...at(endContainer, endOffset));
    sel.removeAllRanges(); sel.addRange(next);
  }

  // Deleting across an item boundary merges lines; untick the item first, or the browser copies
  // its struck-through look into the merged text.
  function untickMergedItem(event) {
    if (!/^delete/.test(event.inputType)) return;
    const range = event.getTargetRanges?.()[0], sel = getSelection();
    const itemOf = node => (node?.nodeType === Node.TEXT_NODE ? node.parentElement : node)?.closest?.('ul.checklist > li');
    const last = itemOf(range ? range.endContainer : sel?.focusNode);
    if (!last?.hasAttribute('data-checked')) return;
    let atStart = false;
    if (event.inputType === 'deleteContentBackward' && sel?.isCollapsed) {
      const before = document.createRange();
      before.selectNodeContents(last); before.setEnd(sel.anchorNode, sel.anchorOffset);
      atStart = !before.toString();
    }
    if (atStart || (range && itemOf(range.startContainer) !== last)) last.removeAttribute('data-checked');
  }

  // The item whose box is at this point. The whole margin beside the text counts, for easy tapping.
  function checklistItemAtBox(event) {
    const list = event.target.closest?.('ul.checklist');
    if (!list || !el.editor.contains(list)) return null;
    const near = event.target.closest('li');
    const items = near && list.contains(near) ? [near] : [...list.children].filter(child => child.tagName === 'LI');
    return items.find(item => {
      const box = item.getBoundingClientRect();
      return event.clientY >= box.top && event.clientY <= box.bottom && event.clientX < box.left && event.clientX > box.left - 48;
    }) || null;
  }

  function toggleChecklistItem(item) {
    const before = serializedEditorHtml();
    item.toggleAttribute('data-checked');
    // A tick changes no nodes, so its undo step just flips the same item back.
    pushEditStep({ before, after: serializedEditorHtml(), flip: item });
    markDirtyFromEditor();
  }

  function toggleChecklistAtCaret() {
    if (isSourceTab()) return togglePlainBox(el.markdownSource.selectionStart);
    const node = getSelection()?.anchorNode;
    const item = (node?.nodeType === Node.TEXT_NODE ? node.parentElement : node)?.closest?.('ul.checklist > li');
    if (!item || !el.editor.contains(item)) return false;
    toggleChecklistItem(item);
    return true;
  }

  // Enter in a finished item: the new, empty line starts unticked.
  function fixNewChecklistItem() {
    const node = getSelection()?.anchorNode;
    const item = (node?.nodeType === Node.TEXT_NODE ? node.parentElement : node)?.closest?.('ul.checklist > li');
    if (!item?.hasAttribute('data-checked')) return;
    const previous = item.previousElementSibling;
    if (previous?.hasAttribute('data-checked') && !previous.textContent.trim()) previous.removeAttribute('data-checked');
    else item.removeAttribute('data-checked');
  }

  function togglePlainBox(position) {
    const area = el.markdownSource;
    if (!isPlainTab() || area.readOnly) return false;
    const start = area.value.lastIndexOf('\n', position - 1) + 1;
    const match = PLAIN_BOX_RE.exec(area.value.slice(start, start + 200));
    if (!match) return false;
    const at = start + match[1].length, top = area.scrollTop;
    replaceSourceRange(at, at + 1, match[2] === '☐' ? '☑' : '☐');
    area.setSelectionRange(position, position);
    area.scrollTop = top;
    return true;
  }

  let sourceHadFocus = false;
  function handlePlainBoxTap() {
    const area = el.markdownSource, position = area.selectionStart;
    if (!isPlainTab() || position !== area.selectionEnd) return;
    const start = area.value.lastIndexOf('\n', position - 1) + 1;
    const match = PLAIN_BOX_RE.exec(area.value.slice(start, start + 200));
    const offset = position - start - (match?.[1].length || 0);
    if (!match || offset < 0 || offset > 1 || !togglePlainBox(position)) return;
    if (!sourceHadFocus) area.blur();   // ticking an item should not open the phone keyboard
  }

  // Enter on a checklist line starts the next item; on an empty item it ends the list.
  function continueSourceChecklist(event) {
    if (event.inputType !== 'insertLineBreak' && event.inputType !== 'insertParagraph') return;
    const area = el.markdownSource, caret = area.selectionStart;
    const previousStart = area.value.lastIndexOf('\n', caret - 2) + 1;
    const match = SOURCE_ITEM_RE.exec(area.value.slice(previousStart, caret - 1));
    if (!match) return;
    if (!match[3].trim()) replaceSourceRange(previousStart, caret, '');
    else replaceSourceRange(caret, caret, `${match[1]}${/[☐☑]/.test(match[2]) ? '☐' : match[2][0] + ' [ ]'} `);
  }

  const CHECKLIST_EXPORT_CSS = 'ul.checklist{list-style:none}ul.checklist>li::before{content:"☐ "}ul.checklist>li[data-checked]::before{content:"☑ "}ul.checklist>li[data-checked]{text-decoration:line-through;color:#777}';
  const checklistMark = item => item.parentElement?.classList.contains('checklist') ? (item.hasAttribute('data-checked') ? '☑' : '☐') : '';
