import type { OpenDuplicateMatch, OpenJob, OpenUser } from '@talentflow/types';

import { normalizeApiUrl, originPattern, TalentFlowClient, TalentFlowError, validateKey, type Settings } from './api';
import { parseProfile, type CapturedProfile } from './profile';
import { capturePageSnapshot } from './snapshot';

/**
 * The popup: connect with a personal API key, read the profile on the
 * current tab, check for duplicates, save, and add to a job. Everything shown
 * from the page or the API goes in through `textContent` or input values,
 * never as HTML.
 */

const SETTINGS_KEY = 'talentflow.settings';
const PROFILE_FIELDS = ['firstName', 'lastName', 'currentTitle', 'currentCompany', 'locationCity', 'locationCountry', 'email', 'phone', 'linkedinUrl'] as const;

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing #${id}`);
  return element as T;
};

let client: TalentFlowClient | null = null;
let me: OpenUser | null = null;
let captured: CapturedProfile | null = null;

function show(view: 'settings' | 'capture'): void {
  $('view-settings').hidden = view !== 'settings';
  $('view-capture').hidden = view !== 'capture';
  $('open-settings').hidden = view === 'settings' || !client;
}

function status(id: string, message: string, kind: 'error' | 'info' = 'info'): void {
  const element = $(id);
  element.textContent = message;
  element.classList.toggle('error', kind === 'error');
}

function describe(error: unknown): string {
  return error instanceof TalentFlowError || error instanceof Error ? error.message : 'Something went wrong.';
}

async function loadSettings(): Promise<Settings | null> {
  const stored = (await chrome.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY] as Settings | undefined;
  return stored?.apiUrl && stored.apiKey ? stored : null;
}

async function connect(settings: Settings): Promise<void> {
  const next = new TalentFlowClient(settings);
  me = await next.me();
  client = next;
  $('who').textContent = `Signed in as ${me.name} (${me.email}).`;
  $('disconnect').hidden = false;
  show('capture');
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

$('settings-form').addEventListener('submit', (event) => {
  event.preventDefault();
  void (async () => {
    const button = $<HTMLButtonElement>('save-settings');
    button.disabled = true;
    try {
      const apiUrl = normalizeApiUrl($<HTMLInputElement>('api-url').value);
      const apiKey = validateKey($<HTMLInputElement>('api-key').value);
      // Ask for access to this one API origin only (a user gesture, so Chrome shows its prompt).
      const granted = await chrome.permissions.request({ origins: [originPattern(apiUrl)] });
      if (!granted) throw new TalentFlowError('The extension needs permission to reach your TalentFlow API.', 0);
      await connect({ apiUrl, apiKey });
      await chrome.storage.local.set({ [SETTINGS_KEY]: { apiUrl, apiKey } });
      $<HTMLInputElement>('api-key').value = '';
      status('settings-status', '');
    } catch (error) {
      status('settings-status', describe(error), 'error');
    } finally {
      button.disabled = false;
    }
  })();
});

$('disconnect').addEventListener('click', () => {
  void chrome.storage.local.remove(SETTINGS_KEY).then(() => {
    client = null;
    me = null;
    $('disconnect').hidden = true;
    status('settings-status', 'Key removed from this browser. Revoke it in TalentFlow if you no longer need it.');
    show('settings');
  });
});

$('open-settings').addEventListener('click', () => show('settings'));

// ---------------------------------------------------------------------------
// Capture → review → save
// ---------------------------------------------------------------------------

function fillForm(profile: CapturedProfile): void {
  for (const field of PROFILE_FIELDS) $<HTMLInputElement>(`f-${field}`).value = profile[field] ?? '';
  const where = { linkedin: 'LinkedIn profile', 'json-ld': 'profile data on the page', page: 'the page text' }[profile.via];
  $('via').textContent = `Read from ${where}. Check the details before saving.`;
  $('profile-form').hidden = false;
  $('saved').hidden = true;
}

function readForm(): CapturedProfile {
  if (!captured) throw new Error('Read a page first.');
  const value = (field: (typeof PROFILE_FIELDS)[number]) => $<HTMLInputElement>(`f-${field}`).value.trim() || null;
  return {
    ...captured,
    firstName: value('firstName') ?? '',
    lastName: value('lastName') ?? '',
    currentTitle: value('currentTitle'),
    currentCompany: value('currentCompany'),
    locationCity: value('locationCity'),
    locationCountry: value('locationCountry'),
    email: value('email'),
    phone: value('phone'),
    linkedinUrl: value('linkedinUrl'),
  };
}

function renderDuplicates(matches: OpenDuplicateMatch[]): void {
  const list = $('duplicate-list');
  list.replaceChildren();
  for (const match of matches) {
    const item = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = `${match.name}${match.currentCompany ? `, ${match.currentCompany}` : ''} (${match.matchType === 'FUZZY' ? 'similar name' : `same ${match.matchType.toLowerCase()}`})`;
    item.append(label);
    if (me) {
      const link = document.createElement('a');
      link.href = `${me.appUrl}/candidates/${encodeURIComponent(match.id)}`;
      link.target = '_blank';
      link.rel = 'noreferrer';
      link.textContent = 'Open';
      item.append(link);
    }
    list.append(item);
  }
  $('duplicates').hidden = matches.length === 0;
  $<HTMLInputElement>('allow-duplicate').checked = false;
}

$('capture').addEventListener('click', () => {
  void (async () => {
    status('capture-status', 'Reading the page…');
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id || !tab.url || !/^https?:/i.test(tab.url)) throw new Error('Open a profile page in this tab first.');
      const [result] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: capturePageSnapshot });
      if (!result?.result) throw new Error('This page could not be read.');
      captured = parseProfile(result.result);
      fillForm(captured);
      status('capture-status', captured.firstName ? '' : 'No name found on this page; fill it in below.');
      if (client) renderDuplicates(await client.duplicates(captured));
    } catch (error) {
      status('capture-status', describe(error), 'error');
    }
  })();
});

$('profile-form').addEventListener('submit', (event) => {
  event.preventDefault();
  void (async () => {
    if (!client) return show('settings');
    const button = $<HTMLButtonElement>('save-candidate');
    button.disabled = true;
    try {
      const profile = readForm();
      if (!profile.firstName) throw new Error('Enter at least a first name.');
      const allowDuplicate = $<HTMLInputElement>('allow-duplicate').checked;
      if (!allowDuplicate) {
        const matches = await client.duplicates(profile);
        if (matches.length > 0) {
          renderDuplicates(matches);
          throw new Error('This person may already be in TalentFlow. Open the match, or tick “Save as a new candidate anyway”.');
        }
      }
      const candidate = await client.createCandidate(profile, allowDuplicate);
      $('profile-form').hidden = true;
      $('saved').hidden = false;
      $('saved-text').textContent = `Saved ${candidate.firstName} ${candidate.lastName}.`;
      const open = $<HTMLAnchorElement>('open-candidate');
      open.href = me ? `${me.appUrl}/candidates/${encodeURIComponent(candidate.id)}` : '#';
      open.dataset.candidateId = candidate.id;
      status('capture-status', '');
      await searchJobs('');
    } catch (error) {
      status('capture-status', describe(error), 'error');
    } finally {
      button.disabled = false;
    }
  })();
});

// ---------------------------------------------------------------------------
// Add to a job
// ---------------------------------------------------------------------------

function renderJobs(jobs: OpenJob[]): void {
  const list = $('job-list');
  list.replaceChildren();
  for (const job of jobs) {
    const item = document.createElement('li');
    const label = document.createElement('span');
    label.textContent = `${job.title}${job.client ? ` · ${job.client.name}` : ''}`;
    const add = document.createElement('button');
    add.type = 'button';
    add.textContent = 'Add';
    add.addEventListener('click', () => {
      void (async () => {
        const candidateId = $<HTMLAnchorElement>('open-candidate').dataset.candidateId;
        if (!client || !candidateId) return;
        add.disabled = true;
        try {
          await client.addToJob(job.id, candidateId);
          add.textContent = 'Added';
        } catch (error) {
          add.disabled = false;
          status('capture-status', describe(error), 'error');
        }
      })();
    });
    item.append(label, add);
    list.append(item);
  }
  if (jobs.length === 0) {
    const empty = document.createElement('li');
    empty.textContent = 'No open jobs found.';
    list.append(empty);
  }
}

async function searchJobs(search: string): Promise<void> {
  if (!client) return;
  try {
    renderJobs(await client.openJobs(search));
  } catch (error) {
    status('capture-status', describe(error), 'error');
  }
}

let searchTimer: ReturnType<typeof setTimeout> | undefined;
$<HTMLInputElement>('job-search').addEventListener('input', (event) => {
  clearTimeout(searchTimer);
  const value = (event.target as HTMLInputElement).value;
  searchTimer = setTimeout(() => void searchJobs(value), 300);
});

// ---------------------------------------------------------------------------

void (async () => {
  const settings = await loadSettings();
  if (!settings) return show('settings');
  $<HTMLInputElement>('api-url').value = settings.apiUrl;
  try {
    await connect(settings);
  } catch (error) {
    status('settings-status', describe(error), 'error');
    $('disconnect').hidden = false;
    show('settings');
  }
})();
