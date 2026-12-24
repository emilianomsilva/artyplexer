<script lang="ts">
  import { api } from '../lib/api';
  import { t } from '../lib/i18n';
  import { hasPassword, locked } from '../lib/store';
  import { uiIcon } from '../lib/icons';

  let password = '';
  let error = '';
  let busy = false;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;

  async function unlock(): Promise<void> {
    if (busy || !password) return;
    busy = true;
    error = '';
    try {
      const r = await api.verifyPassword(password);
      hasPassword.set(r.hasPassword);
      if (r.ok) {
        password = '';
        locked.set(false); // main also broadcasts lock-changed (state reload)
      } else {
        password = '';
        error = r.retryAfterMs ? $t.tooManyAttemptsMsg : $t.wrongPasswordMsg;
        if (r.retryAfterMs) {
          busy = false;
          retryTimer = setTimeout(() => { busy = false; retryTimer = undefined; }, Math.min(r.retryAfterMs, 10000));
          return;
        }
      }
    } catch (e) {
      error = (e as Error).message;
    } finally {
      if (!error) busy = false;
      else if (!retryTimer) busy = false;
    }
  }
</script>

<div class="lockscreen">
  <form class="lockcard" on:submit|preventDefault={unlock}>
    <div class="lockicon">{@html uiIcon('lock', '#60a5fa')}</div>
    <h2>{$t.lockTitle}</h2>
    <p class="sub">{$t.lockSubtitle}</p>
    <label class="field-label" for="lock-password">{$t.lockPasswordLabel}</label>
    <!-- svelte-ignore a11y-autofocus -->
    <input
      id="lock-password"
      type="password"
      bind:value={password}
      autocomplete="current-password"
      disabled={busy}
      autofocus
    />
    {#if error}
      <div class="lockerror" role="alert">{error}</div>
    {/if}
    <button type="submit" class="primary unlock" disabled={busy || !password}>{$t.unlockBtn}</button>
  </form>
</div>

<style>
  .lockscreen {
    position: fixed;
    inset: 0;
    display: grid;
    place-items: center;
    background: var(--gx-window);
    z-index: 200;
  }
  .lockcard {
    width: min(360px, 90vw);
    display: flex;
    flex-direction: column;
    gap: 8px;
    background: var(--gx-panel);
    border: 1px solid var(--gx-border);
    border-radius: 12px;
    box-shadow: var(--gx-shadow);
    padding: 26px 24px;
    text-align: center;
  }
  .lockicon { display: flex; justify-content: center; color: var(--gx-accent); }
  .lockicon :global(svg) { width: 34px; height: 34px; }
  .lockcard h2 { margin: 2px 0 0; font-size: 17px; }
  .sub { margin: 0 0 8px; color: var(--gx-muted); font-size: 12.5px; }
  .field-label { text-align: left; font-size: 12px; color: var(--gx-muted); font-weight: 600; }
  .lockcard input { width: 100%; text-align: center; }
  .lockerror { color: #f87171; font-size: 12.5px; }
  .unlock { margin-top: 8px; }
</style>
