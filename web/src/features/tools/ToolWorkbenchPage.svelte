<script lang="ts">
  import type { Component } from 'svelte';
  import { t } from '../../lib/i18n/index.svelte';
  import { navigate } from '../../lib/router.svelte';
  import { Button, EmptyState, Icon, IconButton } from '../../ui';
  import { isFavoriteTool, toggleFavoriteTool } from './favorites.svelte';
  import { getToolMetaById, toolDescription, toolName } from './registry';

  interface Props {
    toolId: string;
  }

  let { toolId }: Props = $props();

  let LoadedComponent = $state<Component | null>(null);
  let helpOpen = $state(false);
  let loading = $state(false);
  let loadError = $state('');
  let reloadNonce = $state(0);

  const meta = $derived(getToolMetaById(toolId));
  const starred = $derived(meta ? isFavoriteTool(meta.id) : false);

  $effect(() => {
    void reloadNonce;
    helpOpen = false;
    const current = meta;
    LoadedComponent = null;
    loadError = '';
    if (!current) {
      loading = false;
      return;
    }

    let cancelled = false;
    loading = true;
    current
      .load()
      .then((mod) => {
        if (!cancelled) {
          LoadedComponent = mod.default;
        }
      })
      .catch((err) => {
        if (!cancelled) {
          loadError = err instanceof Error ? err.message : String(err);
        }
      })
      .finally(() => {
        if (!cancelled) {
          loading = false;
        }
      });

    return () => {
      cancelled = true;
    };
  });
</script>

<svelte:window onkeydown={(e) => { if (e.key === 'Escape') helpOpen = false; }} />

{#if !meta}
  <EmptyState
    title={t('unknownToolTitle', undefined, 'tools')}
    reason={t('unknownToolReason', { id: toolId }, 'tools')}
  >
    {#snippet actions()}
      <Button variant="primary" size="sm" onclick={() => navigate('/tools')}>
        {t('backToIndex', undefined, 'tools')}
      </Button>
    {/snippet}
  </EmptyState>
{:else}
  <section class="plate wb-shell">
    <header class="wb-shell__head">
      <IconButton icon="chevron-left" label={t('backToIndex', undefined, 'tools')} onclick={() => navigate('/tools')} />
      <span class="well wb-shell__icon" aria-hidden="true">
        <Icon name={meta.icon} size="md" />
      </span>
      <h2>{toolName(meta.id)}</h2>
      <button
        type="button"
        class="wb-shell__help"
        aria-label={t('about', undefined, 'tools')}
        aria-describedby="tool-description"
        aria-expanded={helpOpen}
        onpointerenter={(e) => { if (e.pointerType === 'mouse') helpOpen = true; }}
        onpointerleave={(e) => { if (e.pointerType === 'mouse' && !e.currentTarget.matches(':focus-visible')) helpOpen = false; }}
        onfocus={(e) => { if (e.currentTarget.matches(':focus-visible')) helpOpen = true; }}
        onblur={() => (helpOpen = false)}
        onclick={(e) => (helpOpen = (e instanceof PointerEvent && e.pointerType === 'mouse') || !helpOpen)}
      >?</button>
      <span id="tool-description" role="tooltip" class="sheet-plate wb-shell__tip" hidden={!helpOpen}>
        {toolDescription(meta.id)}
      </span>
      <div class="wb-shell__right">
        <IconButton
          icon="star"
          label={t(starred ? 'favoriteRemove' : 'favoriteAdd', undefined, 'tools')}
          active={starred}
          onclick={() => toggleFavoriteTool(meta.id)}
        />
      </div>
    </header>

    <div class="wb-shell__body">
      {#if loadError}
        <EmptyState
          title={t('loadFailedTitle', undefined, 'tools')}
          reason={loadError}
        >
          {#snippet actions()}
            <Button variant="primary" size="sm" onclick={() => (reloadNonce += 1)}>
              {t('retryLoad', undefined, 'tools')}
            </Button>
          {/snippet}
        </EmptyState>
      {:else if loading || !LoadedComponent}
        <p class="wb-shell__loading mono">{t('loadingTool', undefined, 'tools')}</p>
      {:else}
        <LoadedComponent />
      {/if}
    </div>
  </section>
{/if}

<style>
  .wb-shell {
    padding: 1.375rem 1.5rem 1.625rem;
    display: flex;
    flex-direction: column;
    gap: 1.375rem;
  }

  .wb-shell__head {
    position: relative;
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding-bottom: 1rem;
    border-bottom: 1px solid var(--hairline);
  }

  .wb-shell__icon {
    width: 2.375rem;
    height: 2.375rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 0.5625rem;
    color: var(--mint);
    flex-shrink: 0;
  }

  .wb-shell__head h2 {
    font-size: 1.125rem;
    line-height: 1.35;
    overflow-wrap: anywhere;
  }

  .wb-shell__help {
    border: 0;
    background: transparent;
    color: var(--ink-2);
    padding: 0;
    flex: none;
    height: 2rem;
    width: 2rem;
    border-radius: 50%;
    box-shadow: inset 0 0 0 1px var(--hairline);
  }

  .wb-shell__help[aria-expanded='true'] {
    background: var(--groove);
    color: var(--mint);
  }

  .wb-shell__tip {
    position: absolute;
    left: 0;
    top: calc(100% - 0.5rem);
    z-index: 5;
    padding: 0.875rem 1rem;
    max-width: min(100%, 32rem);
    font-size: var(--text-base);
    line-height: 1.6;
  }

  .wb-shell__right {
    margin-left: auto;
  }

  .wb-shell__loading {
    padding: 2rem 0;
    text-align: center;
    font-size: 0.8125rem;
    color: var(--ink-3);
  }

  @media (max-width: 720px) {
    .wb-shell { padding: 1rem; gap: 1rem; }
    .wb-shell__head { gap: 0.5rem; padding-bottom: 0.75rem; }
    .wb-shell__head h2 { font-size: 1rem; }
    .wb-shell__icon { display: none; }
  }
</style>
