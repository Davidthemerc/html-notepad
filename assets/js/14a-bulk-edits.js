  // ===========================================================================
  // LARGE EDITS: FAST FORMATTING WITH UNDO
  // ===========================================================================
  // The browser's formatting commands take time quadratic in the number of selected lines (seconds
  // for 1,000 lines, minutes for more), so long selections are formatted directly in the DOM. The
  // browser's undo cannot see such changes, so each one is recorded here as an undo step.
  //
  // A step is offered only while the note looks exactly as it did right after (or, for redo, right
  // before) the change; until then undo/redo belong to the browser. The change is made on a copy of
  // the note and undo puts the original nodes back, so older browser undo steps keep working.

  const EDIT_HISTORY_LIMIT = 5;
  const editHistories = new WeakMap();   // tab -> { undo: [], redo: [] }

  function editHistory(tab = currentTab()) {
    if (!editHistories.has(tab)) editHistories.set(tab, { undo: [], redo: [] });
    return editHistories.get(tab);
  }

  function pushEditStep(step) {
    const history = editHistory();
    history.undo.push(step);
    if (history.undo.length > EDIT_HISTORY_LIMIT) history.undo.shift();
    history.redo = [];
  }

  // Ordinary typing after an undo makes the undone steps unreachable, as in any editor.
  function noteOrdinaryInput(event) {
    if (!/^history/.test(event?.inputType || '') && currentTab()) editHistory().redo = [];
  }

  function editorSelectionPaths() {
    const sel = getSelection();
    if (!sel?.rangeCount || !el.editor.contains(sel.anchorNode)) return null;
    const range = sel.getRangeAt(0);
    const path = node => {
      const indexes = [];
      for (; node !== el.editor; node = node.parentNode) indexes.unshift([...node.parentNode.childNodes].indexOf(node));
      return indexes;
    };
    return { start: path(range.startContainer), startOffset: range.startOffset, end: path(range.endContainer), endOffset: range.endOffset };
  }

  function selectEditorPaths(paths) {
    if (!paths) return;
    try {
      const node = path => path.reduce((at, index) => at.childNodes[index], el.editor);
      const range = document.createRange();
      range.setStart(node(paths.start), paths.startOffset);
      range.setEnd(node(paths.end), paths.endOffset);
      const sel = getSelection();
      sel.removeAllRanges(); sel.addRange(range);
      rememberEditorSelection();
    } catch {}
  }

  function withRichUndo(change) {
    const before = serializedEditorHtml(), beforeNodes = [...el.editor.childNodes], beforeSelection = editorSelectionPaths();
    el.editor.replaceChildren(...beforeNodes.map(node => node.cloneNode(true)));
    selectEditorPaths(beforeSelection);
    change();
    if (settings.autoLinks) linkifyEditorPreservingSelection(false);   // otherwise done on save, altering the note
    const after = serializedEditorHtml();
    if (after !== before) pushEditStep({ before, after, beforeNodes, beforeSelection, afterNodes: null, afterSelection: editorSelectionPaths() });
  }

  function withSourceUndo(change) {
    const area = el.markdownSource, before = area.value, beforeCaret = area.selectionStart;
    change();
    if (area.value !== before) pushEditStep({ source: true, before, after: area.value, beforeCaret, afterCaret: area.selectionStart });
  }

  // Returns true if it handled the undo/redo; otherwise the browser should.
  function stepEditHistory(redo = false) {
    if (!currentTab()) return false;
    const history = editHistory(), from = redo ? history.redo : history.undo, step = from[from.length - 1];
    if (!step || !!step.source !== isSourceTab()) return false;
    if (step.source) {
      const area = el.markdownSource;
      if (area.value !== (redo ? step.before : step.after)) return false;
      setSourceText(redo ? step.after : step.before);
      const caret = redo ? step.afterCaret : step.beforeCaret;
      area.setSelectionRange(caret, caret);
    } else {
      if (serializedEditorHtml() !== (redo ? step.before : step.after)) return false;
      const leaving = [...el.editor.childNodes], top = el.editor.scrollTop;
      if (step.flip?.isConnected) step.flip.toggleAttribute('data-checked');
      else if (step.flip) return false;
      else if (redo) { step.beforeNodes = leaving; el.editor.replaceChildren(...step.afterNodes); selectEditorPaths(step.afterSelection); }
      else { step.afterNodes = leaving; el.editor.replaceChildren(...step.beforeNodes); selectEditorPaths(step.beforeSelection); }
      el.editor.scrollTop = top;
      selectImage(null);
      scheduleSpellcheck();
    }
    from.pop();
    (redo ? history.undo : history.redo).push(step);
    markDirtyFromEditor();
    updateLineNumbers();
    if (!el.findBar.hidden) refreshFindMatches({ fromTyping: true });
    return true;
  }

  function handleHistoryKeys(event) {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    const key = event.key.toLowerCase();
    const redo = key === 'y' || (key === 'z' && event.shiftKey);
    if ((redo || key === 'z') && stepEditHistory(redo)) event.preventDefault();
  }

  // ---- Direct formatting ----------------------------------------------------

  function largeSelectionRange() {
    const sel = getSelection();
    if (isSourceTab() || !sel?.rangeCount || sel.isCollapsed || !el.editor.contains(sel.anchorNode)) return null;
    const range = sel.getRangeAt(0);
    if (range.toString().length > 4000) return range;
    return el.editor.childNodes.length > 40 && range.cloneContents().childNodes.length > 40 ? range : null;
  }

  function firstSelectedText(range) {
    const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) if (walker.currentNode.nodeValue.trim() && range.intersectsNode(walker.currentNode)) return walker.currentNode;
    return null;
  }

  const INLINE_FORMAT_TAGS = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'DEL', 'FONT', 'SPAN', 'SUB', 'SUP', 'CODE', 'SMALL', 'BIG', 'A']);
  const isInlineFormat = node => node !== el.editor && INLINE_FORMAT_TAGS.has(node?.tagName) && !node.dataset.tab;

  // Splits the inline elements around `node` so they no longer reach past it on one side.
  function splitInlineAround(node, before) {
    for (let parent = node.parentNode; isInlineFormat(parent); node = parent, parent = node.parentNode) {
      if (!(before ? node.previousSibling : node.nextSibling)) continue;
      const other = parent.cloneNode(false);
      while (before ? node.previousSibling : node.nextSibling) {
        if (before) other.append(parent.firstChild); else other.append(node.nextSibling);
      }
      if (before) parent.before(other); else parent.after(other);
    }
  }

  function selectedTextNodes(range) {
    const { startContainer, startOffset, endContainer, endOffset, commonAncestorContainer: common } = range;
    if (common.nodeType === Node.TEXT_NODE) {
      let node = common;
      if (endOffset < node.length) node.splitText(endOffset);
      if (startOffset > 0) node = node.splitText(startOffset);
      return [node];
    }
    const walker = document.createTreeWalker(common, NodeFilter.SHOW_TEXT), nodes = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.length && range.intersectsNode(node) && !/^(UL|OL|TABLE|TBODY|THEAD|TR)$/.test(node.parentNode.tagName)) nodes.push(node);
    }
    if (nodes.length && nodes[nodes.length - 1] === endContainer) {
      if (endOffset === 0) nodes.pop(); else if (endOffset < endContainer.length) endContainer.splitText(endOffset);
    }
    if (nodes[0] === startContainer) {
      if (startOffset === startContainer.length) nodes.shift(); else if (startOffset > 0) nodes[0] = startContainer.splitText(startOffset);
    }
    return nodes;
  }

  const TOGGLE_FORMATS = {
    bold: { property: 'fontWeight', on: 'bold', off: 'normal', tags: ['B', 'STRONG'], active: style => Number(style.fontWeight) >= 600 },
    italic: { property: 'fontStyle', on: 'italic', off: 'normal', tags: ['I', 'EM'], active: style => style.fontStyle === 'italic' }
  };
  const VALUE_FORMATS = { fontSize: 'fontSize', fontName: 'fontFamily', foreColor: 'color' };
  const hasUnderline = node => node.tagName === 'U' || /underline/.test(node.style?.textDecoration || '');

  function isUnderlined(node) {
    for (let at = node.parentNode; at && at !== el.editor; at = at.parentNode) if (hasUnderline(at)) return true;
    return false;
  }

  function toggleFormatActive(command, node) {
    return command === 'underline' ? isUnderlined(node) : TOGGLE_FORMATS[command].active(getComputedStyle(node.parentNode));
  }

  function formatTextNodes(nodes, command, value) {
    const toggle = TOGGLE_FORMATS[command];
    const turnOff = command === 'removeFormat' ||
      ((toggle || command === 'underline') && toggleFormatActive(command, nodes.find(node => node.nodeValue.trim()) || nodes[0]));

    if (turnOff) {
      splitInlineAround(nodes[0], true);
      splitInlineAround(nodes[nodes.length - 1], false);
      const carriers = new Set();
      for (const node of nodes) for (let at = node.parentNode; isInlineFormat(at); at = at.parentNode) carriers.add(at);
      for (const node of carriers) {
        let unwrap = false;
        if (command === 'removeFormat') unwrap = node.tagName !== 'A';
        else if (command === 'underline') {
          if (node.tagName === 'U') unwrap = true;
          else if (hasUnderline(node)) node.style.textDecoration = node.style.textDecoration.replace(/underline/g, '').trim();
        } else if (toggle.tags.includes(node.tagName)) unwrap = true;
        else node.style[toggle.property] = '';
        if (unwrap) node.replaceWith(...node.childNodes);
      }
      if (!toggle) return;
      // What is still active comes from a heading or block style: override it on the text itself.
      nodes = nodes.map(node => [node, toggle.active(getComputedStyle(node.parentNode))]).filter(item => item[1]).map(item => item[0]);
    }

    for (const node of nodes) {
      let span = node.parentNode;
      if (span.tagName !== 'SPAN' || span.childNodes.length !== 1 || span === el.editor) {
        span = document.createElement('span');
        node.replaceWith(span);
        span.append(node);
      }
      if (command === 'underline') span.style.textDecoration = `${span.style.textDecoration} underline`.trim();
      else if (toggle) span.style[toggle.property] = turnOff ? toggle.off : toggle.on;
      else span.style[VALUE_FORMATS[command]] = value;
    }
  }

  // Formats a long selection directly. Returns false for ordinary selections (use the browser).
  function formatLargeSelection(command, value) {
    if (!(command in TOGGLE_FORMATS || command in VALUE_FORMATS || command === 'underline' || command === 'removeFormat')) return false;
    if (!largeSelectionRange()) return false;
    const top = el.editor.scrollTop;
    withRichUndo(() => {
      const nodes = selectedTextNodes(getSelection().getRangeAt(0));
      if (!nodes.length) return;
      formatTextNodes(nodes, command, value);
      const range = document.createRange(), sel = getSelection(), last = nodes[nodes.length - 1];
      range.setStart(nodes[0], 0); range.setEnd(last, last.length);
      sel.removeAllRanges(); sel.addRange(range);
      rememberEditorSelection();
    });
    el.editor.scrollTop = top;
    markDirtyFromEditor();
    scheduleSpellcheck();
    updateFormatState();
    return true;
  }
