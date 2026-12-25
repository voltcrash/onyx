<script lang="ts">
  import type { PageController } from '../../routes/page-controller.svelte.ts';
	import { ExternalLink, X } from '@lucide/svelte';


	let { page }: { page: PageController } = $props();
	const github = $derived(page.github);
	const transfer = $derived(page.transfer);
</script>

{#if github.backupMessage || transfer.transferMessage}
	<div class="status-notices fixed right-4.5 bottom-4.5 z-40 flex flex-col [align-items:flex-end] gap-2 [max-width:min(440px,_calc(100vw_-_36px))] [@media((max-width:_700px))]:right-3! [@media((max-width:_700px))]:left-3! [@media((max-width:_700px))]:items-stretch! [@media((max-width:_700px))]:[max-width:none]!">
		{#if transfer.transferMessage}
			<div class="backup-notice error flex items-center gap-2.5 pt-2.5 pr-2.5 pb-2.5 pl-3.25 border border-ok-border rounded-lg bg-ok-bg text-ok-text text-ui-12 [box-shadow:var(--shadow-md)] [animation:rise-corner_0.2s_ease-out] [&_span]:[line-height:1.4] [&_a]:flex [&_a]:items-center [&_a]:gap-1 [&_a]:[color:inherit] [&_a]:[font-weight:650] [&_a]:whitespace-nowrap [&_button]:w-6.25 [&_button]:h-6.25 [&_button]:grid [&_button]:place-items-center [&_button]:border-0 [&_button]:rounded-sm [&_button]:bg-transparent [&_button]:[color:inherit] [&_button]:cursor-pointer [.backup-notice&]:border-danger-border [.backup-notice&]:bg-danger-bg [.backup-notice&]:text-danger-strong [.settings-hint&]:text-danger [.restore-placeholder&]:text-danger-strong" role="alert">
				<span>{transfer.transferMessage}</span>
				<button aria-label="Dismiss import and export status" onclick={() => (transfer.transferMessage = '')}><X size={14} /></button>
			</div>
		{/if}
		{#if github.backupMessage}
			<div class="backup-notice flex items-center gap-2.5 pt-2.5 pr-2.5 pb-2.5 pl-3.25 border border-ok-border rounded-lg bg-ok-bg text-ok-text text-ui-12 [box-shadow:var(--shadow-md)] [animation:rise-corner_0.2s_ease-out] [&_span]:[line-height:1.4] [&_a]:flex [&_a]:items-center [&_a]:gap-1 [&_a]:[color:inherit] [&_a]:[font-weight:650] [&_a]:whitespace-nowrap [&_button]:w-6.25 [&_button]:h-6.25 [&_button]:grid [&_button]:place-items-center [&_button]:border-0 [&_button]:rounded-sm [&_button]:bg-transparent [&_button]:[color:inherit] [&_button]:cursor-pointer [.backup-notice&.error]:[border-color:var(--danger-border)] [.backup-notice&.error]:[background:var(--danger-bg)] [.backup-notice&.error]:[color:var(--danger-strong)]" class:error={github.backupState === 'error'} role={github.backupState === 'error' ? 'alert' : 'status'}>
				<span>{github.backupMessage}</span>
				{#if github.backupCommitUrl}<a href={github.backupCommitUrl} target="_blank" rel="noreferrer">View commit <ExternalLink size={13} /></a>{/if}
				<button aria-label="Dismiss backup status" onclick={() => (github.backupMessage = '')}><X size={14} /></button>
			</div>
		{/if}
	</div>
{/if}
