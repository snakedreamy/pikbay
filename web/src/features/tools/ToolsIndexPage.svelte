<script lang="ts">
  import { getLocale, t } from '../../lib/i18n/index.svelte';
  import { navigate } from '../../lib/router.svelte';
  import { Button, EmptyState, Icon, Select } from '../../ui';
  import { getFavoriteToolIds, isFavoriteTool, toggleFavoriteTool } from './favorites.svelte';
  import {
    getAllToolMetas,
    getCategoryLabel,
    TOOL_CATEGORY_IDS,
    toolName,
  } from './registry';
  import type { ToolCategory, ToolMeta } from './types';

  let selectedCategory = $state<string>('all');
  let starredOnly = $state(false);

  const locale = $derived(getLocale());

  const tools = getAllToolMetas();
  const favIds = $derived(getFavoriteToolIds());

  const starredItems = $derived(
    tools.filter((item) => favIds.includes(item.id))
  );

  // List only categories that currently contain registered tools (scales automatically as new categories are populated)
  const populatedCategories = $derived.by(() => {
    const out: Array<{ id: ToolCategory; label: string; items: ToolMeta[] }> = [];
    for (const catId of TOOL_CATEGORY_IDS) {
      const items = tools.filter((tItem) => tItem.category === catId);
      if (items.length > 0) {
        out.push({
          id: catId,
          label: getCategoryLabel(catId, locale),
          items,
        });
      }
    }
    return out;
  });

  const categorySelectOptions = $derived([
    {
      value: 'all',
      label: t('allCategories', { count: tools.length }, 'tools'),
    },
    ...populatedCategories.map((c) => ({
      value: c.id,
      label: t('categoryOption', { label: c.label, count: c.items.length }, 'tools'),
    })),
  ]);

  const displayedSections = $derived.by(() => {
    if (starredOnly) {
      const filteredFavs =
        selectedCategory === 'all'
          ? starredItems
          : starredItems.filter((item) => item.category === selectedCategory);
      if (filteredFavs.length === 0) return [];
      return [
        {
          key: 'starred',
          title: `★ ${t('sectionStarred', undefined, 'tools')}`,
          items: filteredFavs,
        },
      ];
    }

    if (selectedCategory !== 'all') {
      const found = populatedCategories.find((c) => c.id === selectedCategory);
      if (!found) return [];
      return [{ key: found.id, title: found.label, items: found.items }];
    }

    const sections: Array<{ key: string; title: string; items: ToolMeta[] }> = [];
    if (starredItems.length > 0) {
      sections.push({
        key: 'starred',
        title: `★ ${t('sectionStarred', undefined, 'tools')}`,
        items: starredItems,
      });
    }
    for (const cat of populatedCategories) {
      sections.push({
        key: cat.id,
        title: cat.label,
        items: cat.items,
      });
    }
    return sections;
  });
</script>

<div class="tools-index">
  <!-- Frameless header bar keeping raised card elevation strictly for clickable tool cards -->
  <header class="tools-bar">
    <h2>{t('title', undefined, 'tools')}</h2>

    <div class="tools-bar__controls">
      <Button
        variant={starredOnly ? 'primary' : 'secondary'}
        size="sm"
        onclick={() => (starredOnly = !starredOnly)}
      >
        <Icon name="star" size="xs" />
        <span>{t(starredItems.length ? 'onlyStarred' : 'starred', { count: starredItems.length }, 'tools')}</span>
      </Button>

      <div class="tools-bar__select">
        <Select
          ariaLabel={t('filterCategoryAria', undefined, 'tools')}
          bind:value={selectedCategory}
          options={categorySelectOptions}
        />
      </div>
    </div>
  </header>

  {#if displayedSections.length === 0}
    <EmptyState
      title={t('emptyFavTitle', undefined, 'tools')}
      reason={t('emptyFavReason', undefined, 'tools')}
    />
  {:else}
    <div class="tools-sections">
      {#each displayedSections as section (section.key)}
        <section class="tools-group">
          <header class="tools-group__head">
            <h3>{section.title}</h3>
            <span class="tools-group__count">
              {t('groupCount', { count: section.items.length }, 'tools')}
            </span>
            <span class="tools-group__line" aria-hidden="true"></span>
          </header>

          <div class="tools-grid">
            {#each section.items as item (`${section.key}:${item.id}`)}
              {@const starred = isFavoriteTool(item.id)}
              {@const name = toolName(item.id)}
              <article class="plate tool-card">
                <span class="well tool-card__icon" aria-hidden="true">
                  <Icon name={item.icon} size="md" />
                </span>

                <h4 class="tool-card__name">
                  <a
                    href={`/tools/${item.id}`}
                    class="tool-card__link"
                    title={name}
                    aria-describedby={`summary-${section.key}-${item.id}`}
                    onclick={(e) => {
                      e.preventDefault();
                      navigate(`/tools/${item.id}`);
                    }}
                  >{name}</a>
                </h4>
                <span class="tool-card__badge mono">{item.badge}</span>
                <p class="tool-card__summary" id={`summary-${section.key}-${item.id}`}>
                  {t('summary', undefined, `tool:${item.id}`)}
                </p>

                <button
                  type="button"
                  class="tool-card__star"
                  data-starred={starred ? 'true' : undefined}
                  aria-label={starred
                    ? t('favoriteRemove', undefined, 'tools')
                    : t('favoriteAdd', undefined, 'tools')}
                  aria-pressed={starred ? 'true' : 'false'}
                  onclick={() => toggleFavoriteTool(item.id)}
                >
                  <Icon name="star" size="xs" />
                </button>
              </article>
            {/each}
          </div>
        </section>
      {/each}
    </div>
  {/if}
</div>

<style>
  .tools-index {
    display: flex;
    flex-direction: column;
    gap: 1.75rem;
  }

  .tools-bar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 1rem;
    flex-wrap: wrap;
  }

  .tools-bar h2 {
    font-size: 1.4375rem;
    font-weight: 700;
    line-height: 1.25;
    color: var(--ink);
  }

  .tools-bar__controls {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .tools-bar__select {
    width: 12rem;
  }

  .tools-sections {
    display: flex;
    flex-direction: column;
    gap: 2.125rem;
  }

  .tools-group {
    display: flex;
    flex-direction: column;
    gap: 0.9375rem;
  }

  .tools-group__head {
    display: flex;
    align-items: baseline;
    gap: 0.75rem;
  }

  .tools-group__head h3 {
    font-size: 1.0625rem;
    font-weight: 700;
    letter-spacing: 0.005em;
    color: var(--ink);
    white-space: nowrap;
  }

  .tools-group__count {
    font-size: 0.8125rem;
    color: var(--ink-3);
    white-space: nowrap;
  }

  .tools-group__line {
    flex: 1;
    height: 1px;
    background: var(--hairline);
    align-self: center;
  }

  .tools-grid {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: var(--gap);
  }

  .tool-card {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr);
    gap: 0.125rem 0.9375rem;
    align-content: start;
    padding: 1.0625rem 1.125rem 1.125rem;
    transition:
      transform 0.14s var(--ease-out),
      background-color 0.14s,
      box-shadow 0.14s;
  }

  .tool-card:hover {
    transform: translateY(-2px);
    background: var(--plate-raised);
    box-shadow:
      inset 0 1px 0 var(--plate-hi),
      inset 0 0 0 1px var(--plate-rim),
      0 1px 0 var(--plate-lo),
      var(--plate-shadow-hover);
  }

  .tool-card:active {
    transform: translateY(0.5px);
    box-shadow:
      inset 0 1px 0 var(--plate-hi),
      inset 0 0 0 1px var(--plate-rim),
      0 1px 0 var(--plate-lo);
  }

  .tool-card__icon {
    grid-row: 1 / 3;
    width: 2.75rem;
    height: 2.75rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-radius: 0.625rem;
    color: var(--mint);
    flex-shrink: 0;
    transition: color 0.14s;
  }

  .tool-card:hover .tool-card__icon {
    color: var(--amber);
  }

  .tool-card__link {
    display: block;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .tool-card__link::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    z-index: 1;
  }

  .tool-card__name {
    align-self: end;
    margin-inline-end: 1.875rem;
    font-size: 1rem;
    font-weight: 650;
    line-height: 1.3;
    color: var(--ink);
  }

  .tool-card__badge {
    align-self: start;
    font-size: 0.6875rem;
    font-weight: 500;
    line-height: 1.45;
    color: var(--ink-3);
  }

  .tool-card__summary {
    grid-column: 1 / -1;
    margin-top: 0.625rem;
    min-height: 2lh;
    font-size: var(--text-sm);
    line-height: 1.48;
    text-wrap: pretty;
    overflow-wrap: anywhere;
    color: var(--ink-3);
  }

  .tool-card__star {
    position: absolute;
    top: 0.5rem;
    right: 0.5rem;
    z-index: 2;
    width: 2.5rem;
    height: 2.5rem;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border: 0;
    border-radius: 0.375rem;
    background: transparent;
    color: var(--ink-3);
    opacity: 0.65;
    transition:
      color 0.14s,
      opacity 0.14s,
      background-color 0.14s;
  }

  .tool-card:hover .tool-card__star {
    opacity: 1;
  }

  .tool-card__star:hover {
    background: var(--groove);
    color: var(--amber);
  }

  .tool-card__star[data-starred='true'] {
    opacity: 1;
    color: var(--amber);
  }

  @media (max-width: 1200px) {
    .tools-grid {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }

  @media (max-width: 860px) {
    .tools-grid {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }
  }

  @media (max-width: 560px) {
    .tools-bar__controls {
      width: 100%;
      justify-content: space-between;
    }
    .tools-bar__select {
      flex: 1;
      min-width: 0;
    }
    .tools-grid {
      grid-template-columns: minmax(0, 1fr);
    }
  }
</style>
