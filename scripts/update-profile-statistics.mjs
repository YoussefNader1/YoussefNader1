import { writeFile } from 'node:fs/promises';

const username = 'YoussefNader1';
const token = process.env.GITHUB_TOKEN;
const today = new Date();
const currentMonth = today.toISOString().slice(0, 7);
const monthFormat = new Intl.DateTimeFormat('en', { month: 'short', timeZone: 'UTC' });
const dateFormat = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });
const numberFormat = new Intl.NumberFormat('en');

async function request(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(20_000),
  });

  if (!response.ok) {
    throw new Error(new URL(url).pathname + ' returned HTTP ' + response.status);
  }

  return response;
}

async function getLanguages() {
  const counts = new Map();
  const headers = {
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
  };

  for (let page = 1; ; page += 1) {
    const query = new URLSearchParams({ type: 'owner', per_page: '100', page: String(page) });
    const url = 'https://api.github.com/users/' + username + '/repos?' + query;
    const response = await request(url, { headers });
    const repositories = await response.json();

    if (!Array.isArray(repositories)) {
      throw new Error('GitHub returned an unexpected repository list');
    }

    for (const repository of repositories) {
      if (!repository.private && !repository.fork && repository.name !== username && repository.language) {
        const name = repository.language;
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    }

    if (repositories.length < 100) {
      break;
    }
  }

  return [...counts.entries()].sort(
    ([leftName, leftCount], [rightName, rightCount]) =>
      rightCount - leftCount || leftName.localeCompare(rightName, 'en'),
  );
}

async function getCodingTime() {
  const url = 'https://wakatime.com/api/v1/users/' + username + '/stats/last_7_days';
  const response = await request(url);
  const { data } = await response.json();

  if (!data?.is_coding_activity_visible || !data.is_up_to_date
    || !Number.isFinite(data.total_seconds) || !Number.isFinite(data.daily_average)) {
    throw new Error('A current public WakaTime summary is unavailable');
  }

  return data;
}

async function getContributions() {
  if (token) {
    try {
      const response = await request('https://api.github.com/graphql', {
        method: 'POST',
        headers: {
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          query: 'query($login: String!) { user(login: $login) { contributionsCollection { contributionCalendar { weeks { contributionDays { date contributionCount } } } } } }',
          variables: { login: username },
        }),
      });
      const result = await response.json();
      const weeks = result.data?.user?.contributionsCollection?.contributionCalendar?.weeks;

      if (result.errors?.length || !weeks?.length) {
        throw new Error('The workflow token could not read the contribution calendar');
      }

      const days = weeks.flatMap(({ contributionDays }) => contributionDays);
      const contributions = summarizeContributions(days);
      console.log('Contribution source: GitHub GraphQL API');
      return contributions;
    } catch (error) {
      console.warn('GraphQL calendar unavailable. Falling back to the public GitHub calendar. ' + error.message);
    }
  }

  const response = await request('https://github.com/users/' + username + '/contributions');
  const html = await response.text();
  const labels = new Map();
  const days = [];

  for (const match of html.matchAll(/<tool-tip\b[^>]*\bfor="(contribution-day-component-[^"]+)"[^>]*>\s*(No|[\d,]+) contributions?\b/g)) {
    const [, id, count] = match;
    labels.set(id, count === 'No' ? 0 : Number(count.replaceAll(',', '')));
  }

  for (const match of html.matchAll(/<td\b[^>]*\bdata-date="(\d{4}-\d{2}-\d{2})"[^>]*\bid="(contribution-day-component-[^"]+)"/g)) {
    const [, date, id] = match;
    if (!labels.has(id)) {
      throw new Error('The public GitHub calendar is missing a daily count');
    }
    days.push({ date, contributionCount: labels.get(id) });
  }

  const contributions = summarizeContributions(days);
  console.log('Contribution source: public GitHub calendar');
  return contributions;
}

function summarizeContributions(days) {
  const counts = new Map();
  for (const { date, contributionCount } of days) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(contributionCount) || contributionCount < 0) {
      throw new Error('GitHub returned invalid contribution data');
    }
    if (counts.has(date)) {
      throw new Error('GitHub returned a duplicate contribution date');
    }
    counts.set(date, contributionCount);
  }

  const start = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 11, 1));
  const last = [...counts.keys()].sort().at(-1);
  const end = new Date(last + 'T00:00:00Z');
  if (!last || !last.startsWith(currentMonth) || !Number.isFinite(end.valueOf()) || end > today) {
    throw new Error('GitHub returned a missing or outdated contribution calendar');
  }

  const months = new Map();
  const day = new Date(start);

  for (; day <= end; day.setUTCDate(day.getUTCDate() + 1)) {
    const date = day.toISOString().slice(0, 10);
    const month = date.slice(0, 7);
    if (!counts.has(date)) {
      throw new Error('GitHub returned an incomplete contribution calendar at ' + date);
    }
    if (!months.has(month)) {
      months.set(month, { label: monthFormat.format(day), total: 0 });
    }
    months.get(month).total += counts.get(date);
  }

  return { months: [...months.values()], start, end };
}

const colors = {
  dark: '#101927',
  panel: '#1a273a',
  line: '#33445d',
  text: '#f7faff',
  muted: '#b9c8dc',
  teal: '#69e5c6',
  purple: '#b8a7ff',
  blue: '#84c3ff',
};

function escapeXml(value) {
  return String(value).replace(/[&<>"]/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;',
  })[character]);
}

function text(x, y, value, size, color, { weight = 400, anchor = 'start' } = {}) {
  return '<text x="' + x + '" y="' + y + '" font-size="' + size + '" fill="' + color
    + '" font-weight="' + weight + '" text-anchor="' + anchor + '">' + escapeXml(value) + '</text>';
}

function rectangle(x, y, width, height, fill, radius = 5) {
  return '<rect x="' + x + '" y="' + y + '" width="' + width + '" height="' + height
    + '" rx="' + radius + '" fill="' + fill + '"/>';
}

function line(x1, y, x2) {
  return '<path d="M' + x1 + ' ' + y + 'H' + x2 + '" stroke="' + colors.line + '"/>';
}

function card(height, title, subtitle, description, accent, body) {
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" width="760" height="' + height
      + '" viewBox="0 0 760 ' + height + '" role="img" aria-labelledby="title description">',
    '  <title id="title">' + escapeXml(title) + '</title>',
    '  <desc id="description">' + escapeXml(description) + '</desc>',
    '  <defs><linearGradient id="background" x2="1" y2="1"><stop stop-color="#202b46"/>'
      + '<stop offset="1" stop-color="' + colors.dark + '"/></linearGradient></defs>',
    '  <g font-family="system-ui, sans-serif">',
    '    ' + '<rect x="1" y="1" width="758" height="' + (height - 2)
      + '" rx="22" fill="url(#background)" stroke="' + colors.line + '"/>',
    '    ' + rectangle(29, 26, 6, 53, accent, 3),
    '    ' + text(50, 53, title, 31, colors.text, { weight: 700 }),
    '    ' + text(50, 77, subtitle, 16, colors.muted),
    ...body.map((element) => '    ' + element),
    '  </g>',
    '</svg>',
    '',
  ].join('\n');
}

function languageChart(languages) {
  const total = languages.reduce((sum, [, count]) => sum + count, 0);
  const max = languages[0]?.[1] ?? 1;
  const visible = languages.slice(0, 7);
  if (visible.length < languages.length) {
    visible.push(['Other', languages.slice(7).reduce((sum, [, count]) => sum + count, 0)]);
  }
  const scale = Math.max(max, visible.at(-1)?.[1] ?? 0);
  const height = Math.max(190, 157 + visible.length * 36);
  const content = [
    text(727, 53, numberFormat.format(total), 31, colors.purple, { weight: 700, anchor: 'end' }),
    text(727, 77, 'repositories', 15, colors.muted, { anchor: 'end' }),
  ];

  for (const [index, [name, count]] of visible.entries()) {
    const y = 115 + index * 36;
    const accent = [colors.purple, colors.teal][index] ?? colors.blue;
    content.push(
      text(30, y + 6, name, 17, colors.text, { weight: 600 }),
      rectangle(235, y - 8, 430, 14, colors.panel, 7),
      rectangle(235, y - 8, 430 * count / scale, 14, accent, 7),
      text(727, y + 6, count, 18, accent, { weight: 700, anchor: 'end' }),
    );
  }

  content.push(
    line(29, height - 47, 731),
    text(30, height - 21, 'Source: GitHub REST API · excludes forks and this profile repository', 15, colors.muted),
  );

  return card(height, 'Public repository languages', 'Repository count by primary language',
    'Public, non-fork repositories excluding this profile. ' + visible.map(([name, count]) => name + ': ' + count).join(', '),
    colors.purple, content);
}

function contributionChart({ months, start, end }) {
  const total = months.reduce((sum, { total }) => sum + total, 0);
  const max = Math.max(4, Math.ceil(Math.max(...months.map(({ total }) => total)) / 4) * 4);
  const bottom = 276;
  const plotHeight = 144;
  const width = 648 / months.length;
  const content = [
    text(727, 53, numberFormat.format(total), 31, colors.teal, { weight: 700, anchor: 'end' }),
    text(727, 77, 'total contributions', 15, colors.muted, { anchor: 'end' }),
  ];

  for (let index = 0; index <= 4; index += 1) {
    const y = bottom - index * plotHeight / 4;
    content.push(line(67, y, 730), text(57, y + 5, max * index / 4, 14, colors.muted, { anchor: 'end' }));
  }

  for (const [index, month] of months.entries()) {
    const x = 76 + width * (index + 0.5);
    const height = month.total / max * plotHeight;
    const accent = index === months.length - 1 ? colors.purple : colors.teal;
    const labelWidth = String(month.total).length * 10 + 10;
    const y = bottom - height;
    if (height > 0) {
      content.push(rectangle(x - 15, y, 30, height, accent, Math.min(5, height / 2)));
    }
    content.push(
      rectangle(x - labelWidth / 2, y - 24, labelWidth, 19, colors.dark, 4),
      text(x, y - 10, month.total, 14, accent, { weight: 700, anchor: 'middle' }),
      text(x, bottom + 25, month.label, 15, colors.muted, { anchor: 'middle' }),
    );
  }

  content.push(
    line(29, 319, 731),
    text(30, 344, 'Current month is partial', 15, colors.muted),
    text(730, 344, dateFormat.format(start) + ' – ' + dateFormat.format(end) + ' UTC',
      15, colors.muted, { anchor: 'end' }),
  );

  return card(365, 'GitHub contribution activity', 'Monthly activity visible on my GitHub profile',
    'Total ' + numberFormat.format(total) + '. ' + months.map(({ label, total }) => label + ': ' + total).join(', '),
    colors.teal, content);
}

function formatDuration(seconds) {
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours + ' h ' + minutes % 60 + ' min';
}

function codingTimeChart(data) {
  const total = formatDuration(data.total_seconds);
  const average = formatDuration(data.daily_average);
  const content = [
    rectangle(30, 104, 340, 95, colors.panel, 12),
    rectangle(389, 104, 341, 95, colors.panel, 12),
    text(51, 133, 'Tracked time', 17, colors.muted),
    text(51, 174, total, 32, colors.teal, { weight: 700 }),
    text(410, 133, 'Reported daily average', 17, colors.muted),
    text(410, 174, average, 32, colors.blue, { weight: 700 }),
    line(29, 220, 731),
    text(30, 247, 'Source: WakaTime public API', 15, colors.muted),
  ];

  return card(269, 'Coding activity over 7 days', 'Time tracked in WakaTime',
    total + ' tracked, with a reported daily average of ' + average, colors.teal, content);
}

const [languages, contributions, codingTime] = await Promise.all([
  getLanguages(),
  getContributions(),
  getCodingTime().catch((error) => {
    console.warn('Keeping the last WakaTime card. ' + error.message);
    return null;
  }),
]);
const outputs = [
  ['public-repo-languages.svg', languageChart(languages)],
  ['github-activity.svg', contributionChart(contributions)],
];

if (codingTime) {
  outputs.push(['wakatime-activity.svg', codingTimeChart(codingTime)]);
}

await Promise.all(outputs.map(([name, contents]) =>
  writeFile(new URL('../assets/' + name, import.meta.url), contents),
));
