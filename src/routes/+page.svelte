<script lang="ts">
	import './layout.css';
	import Seo from '#lib/components/seo.svelte';
	import { structuredData } from '#lib/site.ts';
	import MarkdownWorkspace from '#lib/components/markdown-workspace.svelte';
	import NotesSidebar from '#lib/components/notes-sidebar.svelte';
	import StatusNotices from '#lib/components/status-notices.svelte';
	import { snapSidebarWidth } from '#lib/layout.ts';
	import { createPageController } from './page-controller.svelte.js';

	const page = createPageController();
	let sidebarResizePointerId: number | undefined;
	let sidebarResizing = $state(false);

	function startSidebarResize(event: PointerEvent): void {
		if (event.button !== 0 || !event.isPrimary || sidebarResizePointerId !== undefined) return;
		event.preventDefault();
		sidebarResizePointerId = event.pointerId;
		sidebarResizing = true;
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
	}

	function trackSidebarResize(event: PointerEvent): void {
		if (event.pointerId !== sidebarResizePointerId) return;
		const bounds = (event.currentTarget as HTMLElement).parentElement?.getBoundingClientRect();
		if (!bounds) return;
		const width = page.sidebarSide === 'right' ? bounds.right - event.clientX : event.clientX - bounds.left;
		page.setSidebarWidth(snapSidebarWidth(width));
	}

	function endSidebarResize(event: PointerEvent): void {
		if (event.pointerId !== sidebarResizePointerId) return;
		sidebarResizePointerId = undefined;
		sidebarResizing = false;
		const handle = event.currentTarget as HTMLElement;
		if (handle.hasPointerCapture(event.pointerId)) handle.releasePointerCapture(event.pointerId);
		page.saveSidebarWidth();
	}

	function nudgeSidebarResize(event: KeyboardEvent): void {
		const direction = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
		if (!direction) return;
		event.preventDefault();
		page.setSidebarWidth(page.sidebarWidth + direction * (page.sidebarSide === 'right' ? -10 : 10));
		page.saveSidebarWidth();
	}
</script>

<Seo {structuredData} />

<div class="app [&.sidebar-resizing]:cursor-col-resize! [&.sidebar-resizing_*]:cursor-col-resize! [&.sidebar-resizing]:select-none [&.sidebar-resizing_*]:select-none [&.sidebar-dragging]:cursor-grabbing! [&.sidebar-dragging_*]:cursor-grabbing! max-[900px]:[&.sidebar-open]:after:content-[''] max-[900px]:[&.sidebar-open]:after:fixed max-[900px]:[&.sidebar-open]:after:inset-0 max-[900px]:[&.sidebar-open]:after:z-15 max-[900px]:[&.sidebar-open]:after:bg-scrim max-[900px]:[&.sidebar-open.palette-open]:after:hidden grid [grid-template-columns:var(--sidebar-width)_minmax(0,_1fr)] relative h-dvh bg-paper [&.sidebar-collapsed]:[grid-template-columns:0_minmax(0,_1fr)] [&.sidebar-right]:[grid-template-columns:minmax(0,_1fr)_var(--sidebar-width)] [&.sidebar-right.sidebar-collapsed]:[grid-template-columns:minmax(0,_1fr)_0] [@media((max-width:_900px))]:[grid-template-columns:minmax(0,_1fr)]! [@media((max-width:_900px))]:[&.sidebar-collapsed]:[grid-template-columns:minmax(0,_1fr)]! [@media((max-width:_900px)_and_(pointer:_coarse))]:h-auto! [@media((max-width:_900px)_and_(pointer:_coarse))]:[min-height:100dvh]! [@media((max-width:_900px)_and_(pointer:_coarse))]:[&.sidebar-collapsed]:h-auto! [@media((max-width:_900px)_and_(pointer:_coarse))]:[&.sidebar-collapsed]:[min-height:100dvh]!" class:sidebar-open={page.sidebarOpen} class:sidebar-collapsed={page.sidebarCollapsed} class:sidebar-right={page.sidebarSide === 'right'} class:sidebar-dragging={page.sidebarDropSide !== undefined} class:sidebar-resizing={sidebarResizing} class:palette-open={page.paletteOpen} style={`--sidebar-width: ${page.sidebarWidth}px`}>
	<NotesSidebar
		sidebarSort={page.preferences.sidebarSort}
		onSidebarSort={page.preferences.setSidebarSort}
		vaults={page.vaults}
		activeVaultId={page.activeVaultId}
		activeNoteId={page.activeNoteId}
		results={page.results}
		visibleResults={page.visibleResults}
		folders={page.folders}
		attachments={page.vaultAttachments}
		attachmentFolder={page.attachmentFolder}
		attachmentsHidden={page.attachmentsHidden}
		onOpenAttachment={(id) => void page.previewAttachment(id)}
		onOpenAttachmentInNewTab={(id) => void page.openAttachmentInNewTab(id)}
		searchQuery={page.searchQuery}
		findOpen={page.find.isOpen}
		findQuery={page.find.query}
		findReplacement={page.find.replacement}
		findMatchCase={page.find.matchCase}
		findWholeWord={page.find.wholeWord}
		findMatchCount={page.find.matches.length}
		activeFindMatch={page.find.activeMatch}
		findCanEdit={page.findCanEdit}
		notePage={page.notePage}
		notePageCount={page.notePageCount}
		saveState={page.saveState}
		notesLoaded={page.notesLoaded}
		transferState={page.transfer.transferState}
		storageError={page.storageError}
		paletteOpen={page.paletteOpen}
		searchPending={page.searchPending}
		searchError={page.searchError}
		paletteItems={page.paletteItems}
		settingsOpen={page.settingsOpen}
		isOnline={page.isOnline}
		githubState={page.github.githubState}
		githubUser={page.github.githubUser}
		githubMessage={page.github.githubMessage}
		shortcuts={page.preferences.shortcuts}
		primaryModifier={page.preferences.primaryModifier}
		wordCount={page.wordCount}
		readingMinutes={page.readingMinutes}
		contentWidth={page.contentWidth}
		bind:searchInput={page.searchInput}
		bind:findInput={page.find.input}
		bind:findReplaceInput={page.find.replaceInput}
		bind:noteList={page.noteList}
		onToggleSidebar={page.toggleSidebar}
		onSidebarDragStart={page.startSidebarDrag}
		sidebarSide={page.sidebarSide}
		onSidebarSideChange={page.setSidebarSide}
		onSelectVault={(id) => void page.selectVault(id)}
		onCreateVault={() => void page.createVault()}
		onRenameVault={page.renameVault}
		onCreateNote={() => void page.createNote()}
		onCreateFile={page.createFile}
		onCreateFolder={page.createFolder}
		onDeleteAttachment={(id) => void page.deleteAttachment(id)}
		onRenameFile={page.renameFile}
		onRenameFolder={page.renameFolder}
		onSetFolderIcon={(path, icon) => void page.setFolderIcon(path, icon)}
		onSetFolderPinned={(path, pinned) => void page.setFolderPinned(path, pinned)}
		onSetNotePinned={(id, pinned) => void page.setNotePinned(id, pinned)}
		onMoveFile={(id, folder) => void page.moveFile(id, folder)}
		onMoveFolder={(path, parent) => void page.moveFolder(path, parent)}
		onDeleteFile={(id) => void page.deleteFile(id)}
		onDeleteFolder={(path) => void page.deleteFolder(path)}
		trashedNotes={page.trashedNotes}
		trashOpen={page.fileTree.trashOpen}
		onToggleTrash={page.fileTree.toggleTrash}
		onRestoreFile={(id) => void page.restoreFile(id)}
		onPurgeFile={(id) => void page.purgeFile(id)}
		onEmptyTrash={() => void page.emptyTrash()}
		onCopyFilePath={(path) => void page.fileTree.copyFilePath(path)}
		onCopyFileAs={(id, format) => void page.transfer.copyNoteAs(id, format)}
		onExportFileAs={(id, format) => void page.exportNoteAs(id, format)}
		onSearch={page.queueSearch}
		onFindQueryChange={page.find.setQuery}
		onFindReplacementChange={page.find.setReplacement}
		onFindMatchCaseChange={page.find.setMatchCase}
		onFindWholeWordChange={page.find.setWholeWord}
		onFindPrevious={page.find.previous}
		onFindNext={page.find.next}
		onFindReplace={page.find.replace}
		onFindReplaceAll={page.find.replaceAll}
		onCloseFind={page.find.close}
		onOpenPalette={page.openPalette}
		onClosePalette={page.closePalette}
		onOpenSettings={() => page.openSettings('editor')}
		onOpenStorageSettings={() => page.openSettings('storage')}
		onMoveNoteFocus={page.moveNoteFocus}
		onSelectNote={(id) => void page.selectNote(id)}
		onChangePage={page.changeNotePage}
		onContentWidthChange={page.setContentWidth}
	/>
	<button type="button" class="sidebar-resize absolute z-10 top-0 bottom-0 [left:calc(var(--sidebar-width)_-_10px)] w-2.5 p-0 border-0 bg-transparent cursor-col-resize [touch-action:none] [&::after]:[content:''] [&::after]:absolute [&::after]:[inset:0_auto_0_4px] [&::after]:w-0.25 [&::after]:bg-line-hover [&::after]:opacity-0 [&::after]:[transition:opacity_0.15s_ease] [&:hover::after]:opacity-65 [.sidebar-resizing_&::after]:opacity-65 [&:focus-visible::after]:bg-accent-quiet [&:focus-visible::after]:opacity-100 [.sidebar-collapsed_&]:hidden [.sidebar-right_&]:[right:calc(var(--sidebar-width)_-_10px)] [.sidebar-right_&]:left-auto [@media((max-width:_900px))]:hidden!" aria-label={`Resize notes sidebar, ${page.sidebarWidth} pixels wide`} title="Drag to resize; snaps to the default width" onpointerdown={startSidebarResize} onpointermove={trackSidebarResize} onpointerup={endSidebarResize} onpointercancel={endSidebarResize} onlostpointercapture={endSidebarResize} onkeydown={nudgeSidebarResize}></button>

	<MarkdownWorkspace
		outline={page.outline}
		unlinkedMentions={page.unlinkedMentions}
		onOutline={(heading, index) => void page.navigateOutline(heading, index)}
		onLinkMention={(mention) => void page.linkUnlinkedMention(mention)}
		storageNotice={page.storageNotice}
		storageError={page.storageError}
		sourcePaneVisible={page.sourcePaneVisible}
		renderedPaneVisible={page.renderedPaneVisible}
		paneLayout={page.paneLayout}
		paneOrder={page.paneOrder}
		renderedBlockLines={page.renderedBlockLines}
		renderedBlocks={page.renderedBlocks}
		scrollSync={page.scrollSync}
		markdown={page.markdown}
		markdownLineCount={page.markdownLineCount}
		findOpen={page.find.isOpen}
		findQuery={page.find.query}
		findMatches={page.find.matches}
		activeFindMatch={page.find.activeMatch}
		saveState={page.saveState}
		transferState={page.transfer.transferState}
		hasContent={page.hasContent}
		shortcuts={page.preferences.shortcuts}
		primaryModifier={page.preferences.primaryModifier}
		saveConflict={page.saveConflict}
		onSaveConflictCopy={() => void page.saveConflictCopy()}
		editorBlocked={page.editorBlocked}
		bind:editor={page.editor}
		onRetryStorage={() => void (page.vault ? page.saveDraft() : page.openVault())}
		onDismissStorageNotice={page.dismissStorageNotice}
		onToggleSidebar={page.toggleSidebar}
		onSidebarDragStart={page.startSidebarDrag}
		splitRatio={page.splitRatio}
		contentWidth={page.contentWidth}
		onToggleSourcePane={page.toggleSourcePane}
		resolvedTheme={page.preferences.resolvedTheme}
		colorTheme={page.preferences.colorTheme}
		onToggleRenderedPane={page.toggleRenderedPane}
		onResize={page.setSplitRatio}
		onResizeEnd={page.saveSplitRatio}
		onPlacePane={page.placePane}
		onReload={() => location.reload()}
		onMarkdownChange={page.updateMarkdown}
		onEditorPaste={page.handleEditorPaste}
		onEditorDragOver={page.handleEditorDragOver}
		onEditorDrop={page.handleEditorDrop}
		onNoteLink={(href) => void page.openNoteLink(href)}
		onWikiLink={(target) => void page.openWikiLink(target)}
		onTag={page.openTag}
		backlinks={page.backlinks}
		onOpenBacklink={(id) => void page.openBacklink(id)}
	/>
	{#if page.sidebarDropSide}<div class="sidebar-drop-target fixed [inset:8px_auto_8px_8px] z-40 [width:var(--sidebar-width)] [border:2px_dashed_var(--accent-quiet)] rounded-lg [background:color-mix(in_srgb,_var(--accent-bg-strong)_55%,_transparent)] pointer-events-none [transition:left_0.18s_ease,_right_0.18s_ease] [&[data-side='right']]:right-2 [&[data-side='right']]:left-auto [@media((max-width:_900px))]:w-64.5!" data-side={page.sidebarDropSide} aria-hidden="true"></div>{/if}
</div>

{#if page.imagePreview}
	{#await Promise.all([import('#lib/components/image-preview.svelte'), import('#lib/lazy-styles.ts').then((styles) => styles.loadDialogStyles())]) then [{ default: ImagePreview }]}
	<ImagePreview
		name={page.imagePreview.name}
		src={page.imagePreview.url}
		onClose={page.closeImagePreview}
		onDelete={() => void page.deleteAttachment(page.imagePreview?.id ?? '')}
	/>
	{/await}
{/if}

{#if page.transfer.printing}
	<div class="print-document paper-surface" aria-hidden="true"><article class="prose">{@html page.transfer.printHtml}</article></div>
{/if}

<StatusNotices
	backupMessage={page.github.backupMessage}
	backupState={page.github.backupState}
	backupCommitUrl={page.github.backupCommitUrl}
	transferMessage={page.transfer.transferMessage}
	onDismissBackup={() => (page.github.backupMessage = '')}
	onDismissTransfer={() => (page.transfer.transferMessage = '')}
/>

{#if page.settingsOpen}
	{#await import('#lib/components/settings-dialog.svelte') then { default: SettingsDialog }}
		<SettingsDialog
			creationPreferences={page.creation.preferences}
			onCreationPreferences={page.creation.setPreferences}
			onConfigureEncryption={page.github.configureEncryption}
			vault={page.vault}
			vaultName={page.vaultName}
			isOnline={page.isOnline}
			githubUser={page.github.githubUser}
			githubState={page.github.githubState}
			githubMessage={page.github.githubMessage}
			githubBackup={page.github.githubBackup}
			pendingBackupCount={page.pendingBackupCount}
			backupState={page.github.backupState}
			backupMessage={page.github.backupMessage}
			backupCommitUrl={page.github.backupCommitUrl}
			transferState={page.transfer.transferState}
			theme={page.preferences.theme}
			resolvedTheme={page.preferences.resolvedTheme}
			colorTheme={page.preferences.colorTheme}
			fonts={page.preferences.fonts}
			fontCategories={page.preferences.fontCategories}
			attachmentFolder={page.attachmentFolder}
			attachmentsHidden={page.attachmentsHidden}
			onAttachmentsHiddenChange={page.setAttachmentsHidden}
			onRenameAttachmentFolder={page.renameAttachmentFolder}
			shortcuts={page.preferences.shortcuts}
			primaryModifier={page.preferences.primaryModifier}
			onThemeChange={page.preferences.setTheme}
			onColorThemeChange={page.preferences.setColorTheme}
			onFontChange={page.preferences.setFont}
			onFontCategoryChange={page.preferences.setFontCategory}
			onResetFonts={page.preferences.resetFonts}
			scrollSync={page.scrollSync}
			onToggleScrollSync={page.toggleScrollSync}
			onShortcutChange={page.preferences.setShortcut}
			onResetShortcuts={page.preferences.resetShortcuts}
			bind:section={page.settingsSection}
			onClose={page.closeSettings}
			onConnectGithub={() => void page.github.connectGitHub()}
			onDisconnectGithub={() => void page.github.disconnectGitHub()}
			onSelectRepository={(state) => page.selectBackupRepository(state)}
			onForgetRepository={() => void page.forgetBackupRepository()}
			onAutoBackupChange={(enabled) => void page.github.setAutoBackup(enabled)}
			onBackup={() => void page.beginBackup()}
			onRestore={() => { page.settingsOpen = false; void page.openRestore(); }}
			onImportFolder={() => page.transfer.folderInput?.click()}
			onImportZip={() => page.transfer.zipInput?.click()}
			onExportFolder={() => void page.exportFolder()}
			onExportZip={() => void page.exportZip()}
			onPrepareVaultDeletion={page.settleDraft}
			onDeleteVault={page.clearVault}
		/>
	{/await}
{/if}

<input class="transfer-input hidden" bind:this={page.transfer.folderInput} type="file" webkitdirectory multiple onchange={(event) => void page.importFolder(event.currentTarget.files)} />
<input class="transfer-input hidden" bind:this={page.attachmentInput} type="file" multiple onchange={(event) => void page.attachSelectedFiles(event.currentTarget.files)} />
<input class="transfer-input hidden" bind:this={page.transfer.zipInput} type="file" accept=".zip,application/zip" onchange={(event) => void page.importZip(event.currentTarget.files)} />

{#if page.github.restoreModalOpen}
	{#await import('#lib/components/restore-dialog.svelte') then { default: RestoreDialog }}
		<RestoreDialog
			isOnline={page.isOnline}
			mergeUnlock={page.github.mergeUnlock}
			onUnlock={() => void page.github.submitMergeUnlock()}
			restoreState={page.github.restoreState}
			restoreMessage={page.github.restoreMessage}
			restoreCommits={page.github.restoreCommits}
			pendingBackupCount={page.pendingBackupCount}
			bind:selectedRestoreSha={page.github.selectedRestoreSha}
			bind:restoreOwner={page.github.restoreOwner}
			bind:restoreRepository={page.github.restoreRepository}
			bind:restoreBranch={page.github.restoreBranch}
			bind:restoreDirectory={page.github.restoreDirectory}
			bind:restorePassphrase={page.github.restorePassphrase}
			onClose={() => (page.github.restoreModalOpen = false)}
			onLoadCommits={() => void page.github.loadRestoreCommits()}
			onRestore={() => void page.restoreSelectedCommit()}
			formatCommitDate={page.formatCommitDate}
		/>
	{/await}
{/if}

<!-- Last, so it stacks above any dialog that asked for it. -->
{#if page.confirmation.request}
	{#await import('#lib/components/confirm-dialog.svelte') then { default: ConfirmDialog }}
		{#key page.confirmation.request.id}
			<ConfirmDialog
				eyebrow={page.confirmation.request.eyebrow}
				title={page.confirmation.request.title}
				message={page.confirmation.request.message}
				confirmLabel={page.confirmation.request.confirmLabel}
				danger={page.confirmation.request.danger}
				backupPreview={page.confirmation.request.backupPreview}
				alternatives={page.confirmation.request.alternatives}
				onConfirm={page.confirmation.confirm}
				onCancel={page.confirmation.cancel}
			/>
		{/key}
	{/await}
{/if}


{#if page.history.open}
  {#await import('#lib/components/history-dialog.svelte') then { default: HistoryDialog }}
    <HistoryDialog history={page.history} />
  {/await}
{/if}


{#if page.creation.open}
  {#await import('#lib/components/template-dialog.svelte') then { default: TemplateDialog }}
    <TemplateDialog creation={page.creation} />
  {/await}
{/if}
