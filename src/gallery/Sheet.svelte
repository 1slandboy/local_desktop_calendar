<script lang="ts">
  import {
    Button,
    Checkbox,
    DatePicker,
    Dialog,
    Dropdown,
    Icon,
    IconButton,
    Input,
    Popover,
    SegmentedControl,
    Textarea,
    ThemeRoot,
    TimeList,
    showToast,
    type DropdownOption,
    type ThemeName,
  } from '../lib/ui';

  let { theme, accent, label }: { theme: ThemeName; accent?: string; label?: string } = $props();

  // Fixed "today" so screenshots are reproducible.
  const today = '2026-11-30';

  const calendars: DropdownOption[] = [
    { value: 'work', label: 'Work', dot: 'var(--cal-work)' },
    { value: 'personal', label: 'Personal', dot: 'var(--cal-personal)' },
    { value: 'family', label: 'Family', dot: 'var(--cal-family)' },
    { value: 'errand', label: 'Errand', dot: 'var(--cal-errand)' },
  ];
  const units: DropdownOption[] = ['minutes', 'hours', 'days', 'weeks'].map((v) => ({
    value: v,
    label: v,
  }));

  let view = $state('month');
  let cal = $state('personal');
  let unit = $state('minutes');
  let startDate = $state(today);
  let endDate = $state('');
  let start = $state(9 * 60);
  let end = $state(10 * 60);
  let a = $state(false);
  let b = $state(true);
  let name = $state('Dinner with friends');
  let note = $state('');
  let dialogOpen = $state(false);
  let popoverOpen = $state(false);
  let popoverButton = $state<HTMLElement>();
</script>

<ThemeRoot {theme} {accent}>
  <div class="stage" data-testid="sheet-{theme}">
    <div class="blob b1"></div>
    <div class="blob b2"></div>
    <div class="blob b3"></div>

    <div class="widget">
      <header class="top">
        <div class="titles">
          <div class="greeting">Good morning · Today is Mon, Nov 30</div>
          <div class="title">Design system · {label ?? theme}</div>
        </div>
        <div class="row">
          <IconButton label="Previous"><Icon name="chevron-left" size={14} /></IconButton>
          <button type="button" class="pill-today">Today</button>
          <IconButton label="Next"><Icon name="chevron-right" size={14} /></IconButton>
        </div>
        <SegmentedControl
          label="Calendar view"
          value={view}
          onchange={(v) => (view = v)}
          segments={[
            { value: 'day', label: 'Day' },
            { value: 'week', label: 'Week' },
            { value: 'month', label: 'Month' },
          ]}
        />
        <IconButton label="Theme"><Icon name="palette" size={16} stroke={2} /></IconButton>
        <IconButton label="Calendars"><Icon name="calendar" size={16} stroke={2} /></IconButton>
      </header>

      <div class="grid">
        <section data-testid="buttons">
          <h3>Buttons</h3>
          <div class="row wrap">
            <Button variant="primary" size="lg">
              <Icon name="plus" size={14} stroke={2.8} /> New event
            </Button>
            <Button size="lg">Add</Button>
            <Button variant="primary">Save</Button>
            <Button>Cancel</Button>
            <Button variant="danger">Delete</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="primary" disabled>Disabled</Button>
          </div>
          <div class="row wrap">
            <IconButton label="Hide"><Icon name="minus" size={14} /></IconButton>
            <IconButton label="Edit"><Icon name="pencil" size={15} stroke={2} /></IconButton>
            <IconButton label="Delete"><Icon name="trash" size={15} stroke={2} /></IconButton>
            <IconButton label="Close"><Icon name="close" size={14} /></IconButton>
            <IconButton label="Calendars bell">
              <Icon name="bell" size={16} stroke={2} />
            </IconButton>
          </div>
        </section>

        <section data-testid="inputs">
          <h3>Inputs</h3>
          <Input label="Quick add" size="lg" placeholder="Quick add…  e.g. Dinner Friday 7pm" />
          <Input label="Title" bind:value={name} />
          <Input label="Disabled" value="Disabled" disabled />
          <Textarea label="Description" rows={3} bind:value={note} placeholder="Description" />
        </section>

        <section data-testid="checks">
          <h3>Checkboxes</h3>
          <div class="row wrap">
            <label class="check"><Checkbox bind:checked={a} label="All day" /> All day</label>
            <label class="check"><Checkbox bind:checked={b} label="Checked" /> Checked</label>
            <label class="check">
              <Checkbox checked color="var(--cal-work)" label="Work" /> Work
            </label>
            <label class="check">
              <Checkbox checked color="var(--cal-family)" label="Family" /> Family
            </label>
            <label class="check"><Checkbox disabled label="Disabled" /> Disabled</label>
          </div>
        </section>

        <section data-testid="dropdowns">
          <h3>Drop-downs, date and time pickers</h3>
          <div class="row">
            <Dropdown
              label="Calendar"
              options={calendars}
              value={cal}
              onchange={(v) => (cal = v)}
            />
          </div>
          <div class="row wrap">
            <DatePicker
              label="Start date"
              value={startDate}
              {today}
              onchange={(v) => (startDate = v)}
            />
            <TimeList label="Start time" value={start} onchange={(v) => (start = v)} width={140} />
          </div>
          <div class="row wrap">
            <DatePicker
              label="Until"
              value={endDate}
              {today}
              clearable
              onchange={(v) => (endDate = v)}
            />
            <TimeList
              label="End time"
              value={end}
              after={start}
              onchange={(v) => (end = v)}
              width={190}
            />
          </div>
          <div class="row">
            <Dropdown
              label="Unit"
              options={units}
              value={unit}
              onchange={(v) => (unit = v)}
              width={130}
            />
          </div>
        </section>

        <section data-testid="overlays">
          <h3>Popover, dialog, toast</h3>
          <div class="row wrap">
            <span bind:this={popoverButton}>
              <Button onclick={() => (popoverOpen = !popoverOpen)}>Popover</Button>
            </span>
            <Button onclick={() => (dialogOpen = true)}>Dialog</Button>
            <Button
              onclick={() => showToast('Added “Dinner” · Fri, Dec 4 at 7:00 PM')}
              data-testid="toast-button"
            >
              Toast
            </Button>
          </div>
          <Popover
            anchor={popoverButton}
            open={popoverOpen}
            onclose={() => (popoverOpen = false)}
            label="My calendars"
            placement="bottom-start"
          >
            <div class="pop-head">
              <strong>My calendars</strong>
              <IconButton
                bare
                label="Close calendars"
                size={30}
                onclick={() => (popoverOpen = false)}
              >
                <Icon name="close" size={13} />
              </IconButton>
            </div>
            {#each calendars as c (c.value)}
              <div class="pop-row">
                <label class="pop-label">
                  <Checkbox checked color={c.dot} label={c.label} />{c.label}
                </label>
                <span class="muted">10 min</span>
                <IconButton bare label="Default notifications for {c.label}" size={32}>
                  <Icon name="bell" size={15} stroke={2} />
                </IconButton>
              </div>
            {/each}
            <div class="saved"><span class="green"></span> Saved on this PC</div>
          </Popover>
        </section>

        <section data-testid="type">
          <h3>Type and scrollbar</h3>
          <div class="specimen">Aa Bb 0123456789 · 9:00 AM → 5:00 PM · ← ↑ ↓ – × … ’</div>
          <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
          <div
            class="scroller"
            data-testid="scroller"
            tabindex="0"
            role="region"
            aria-label="Scrollbar demo"
          >
            {#each Array.from({ length: 14 }, (_, i) => i) as i (i)}
              <p>Scrollable row {i + 1}</p>
            {/each}
          </div>
        </section>
      </div>
    </div>

    {#if dialogOpen}
      <Dialog
        title="New event"
        onclose={() => (dialogOpen = false)}
        onsubmit={() => (dialogOpen = false)}
      >
        <Input label="Title" placeholder="Add a title" size="lg" />
        <Dropdown
          label="Calendar in dialog"
          options={calendars}
          value={cal}
          onchange={(v) => (cal = v)}
        />
        <div class="row">
          <DatePicker
            label="Dialog start date"
            value={startDate}
            {today}
            onchange={(v) => (startDate = v)}
          />
          <TimeList
            label="Dialog start time"
            value={start}
            onchange={(v) => (start = v)}
            width={140}
          />
        </div>
        {#snippet footer()}
          <Button variant="danger">Delete</Button>
          <span class="spacer"></span>
          <Button onclick={() => (dialogOpen = false)}>Cancel</Button>
          <Button variant="primary" onclick={() => (dialogOpen = false)}>Save</Button>
        {/snippet}
      </Dialog>
    {/if}
  </div>
</ThemeRoot>

<style>
  .stage {
    position: relative;
    width: 100%;
    height: 100%;
    min-height: 0;
    overflow: hidden;
    padding: 24px;
    background:
      radial-gradient(60% 70% at 18% 18%, #4f6dff 0%, transparent 62%),
      radial-gradient(55% 75% at 88% 28%, #a54bd8 0%, transparent 62%),
      radial-gradient(70% 65% at 58% 105%, #1aa9c4 0%, transparent 62%),
      linear-gradient(160deg, #1a1e4c, #0b0e2c);
  }
  .blob {
    position: absolute;
    border-radius: 50%;
  }
  .b1 {
    left: 8%;
    top: 30%;
    width: 380px;
    height: 380px;
    background: radial-gradient(circle at 35% 35%, #ff9a7a, #ff5f9e 55%, transparent 72%);
    opacity: 0.85;
  }
  .b2 {
    left: 61%;
    top: 36%;
    width: 420px;
    height: 420px;
    background: radial-gradient(circle at 40% 40%, #5ce1e6, #3a7bff 55%, transparent 72%);
    opacity: 0.8;
  }
  .b3 {
    left: 44%;
    top: 6%;
    width: 260px;
    height: 260px;
    background: radial-gradient(circle at 40% 40%, #ffd36e, #ff8a4c 55%, transparent 72%);
    opacity: 0.7;
  }
  .widget {
    position: relative;
    height: 100%;
    display: flex;
    flex-direction: column;
    gap: 18px;
    padding: 22px;
    border-radius: 30px;
    background: var(--glass);
    backdrop-filter: blur(44px) saturate(170%);
    -webkit-backdrop-filter: blur(44px) saturate(170%);
    border: 1px solid rgba(var(--ink), 0.28);
    box-shadow:
      0 30px 80px rgba(5, 8, 30, 0.45),
      inset 0 1px 0 var(--hl);
  }
  .top {
    display: flex;
    align-items: center;
    gap: 12px;
    flex: none;
  }
  .titles {
    flex: 1;
    min-width: 0;
  }
  .greeting {
    font-size: 13px;
    color: rgba(var(--ink), 0.8);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .title {
    margin-top: 2px;
    font-size: 26px;
    font-weight: 700;
    letter-spacing: -0.6px;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .wrap {
    flex-wrap: wrap;
  }
  .pill-today {
    height: 36px;
    padding: 0 14px;
    border: 0;
    border-radius: 18px;
    background: rgba(var(--ink), 0.12);
    color: var(--fg);
    font-size: 13px;
    font-weight: 600;
    cursor: pointer;
  }
  .grid {
    flex: 1;
    min-height: 0;
    overflow: auto;
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
    gap: 14px;
    align-content: start;
    padding-right: 4px;
  }
  section {
    display: flex;
    flex-direction: column;
    gap: 12px;
    padding: 14px;
    border-radius: 18px;
    background: rgba(var(--ink), 0.07);
    border: 1px solid rgba(var(--ink), 0.14);
  }
  h3 {
    margin: 0;
    font-size: 11px;
    font-weight: 600;
    letter-spacing: 0.6px;
    text-transform: uppercase;
    color: rgba(var(--ink), 0.7);
  }
  .check {
    display: inline-flex;
    align-items: center;
    gap: 8px;
    font-size: 14px;
  }
  .specimen {
    font-size: 15px;
    line-height: 1.5;
  }
  .scroller {
    height: 110px;
    overflow: auto;
    padding: 8px 12px;
    border-radius: 12px;
    background: rgba(var(--ink), 0.07);
  }
  .scroller p {
    margin: 0 0 8px;
    font-size: 13px;
  }
  .pop-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 4px;
    font-size: 14px;
    font-weight: 700;
  }
  .pop-head strong {
    font-weight: 700;
  }
  .pop-row {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .pop-label {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 10px;
    min-height: 36px;
    padding: 0 6px;
    border-radius: 10px;
    cursor: pointer;
    font-size: 14px;
  }
  .muted {
    font-size: 11.5px;
    color: rgba(var(--ink), 0.72);
    white-space: nowrap;
  }
  .saved {
    display: flex;
    align-items: center;
    gap: 8px;
    margin-top: 6px;
    padding-top: 10px;
    border-top: 1px solid rgba(var(--ink), 0.14);
    font-size: 12.5px;
    color: rgba(var(--ink), 0.85);
  }
  .green {
    width: 8px;
    height: 8px;
    border-radius: 4px;
    background: var(--ok);
  }
  .spacer {
    flex: 1;
  }
</style>
