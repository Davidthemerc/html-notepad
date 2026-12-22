  // ===========================================================================
  // STARTUP
  // ===========================================================================

  async function init() {
    // Cross-file initialization must happen here, after all ordered runtime
    // scripts have executed. This preserves the old single-script hoisting behavior.
    settings = loadSettings();
    setupManifest();
    buildColorPalette();
    buildSpecialChars();
    applySettings();
    setupViewportSync();
    setFilesDrawer(false);
    scheduleRulerBuild();
    bindEvents();
    try {
      db = await openDb();
      await loadStorageOverflow();
      await refreshFiles();
      const restored = await restoreSession() || restoreDrafts();
      if (!restored) { newTab('', { name: uniqueUntitledName(), dirty: false }); status(''); }
    } catch (err) {
      console.error(err);
      status('IndexedDB could not be opened. Your browser may be blocking local storage for this file.');
      toast('Storage initialization failed.');
      newTab('', { name: 'Untitled', dirty: false });
    }
    setTimeout(finishStartup, 0);
  }

  // Housekeeping that must not delay showing the user's notes.
  async function finishStartup() {
    setupPwaRuntime();
    if (!db) return;
    try {
      await refreshRestoreSafetyUi();
      await purgeExpiredTrash();
    } catch (error) { console.warn('Startup housekeeping failed:', error); }
  }


  init();
