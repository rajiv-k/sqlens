// ============================================================================
// SQL to ERD Viewer - Main Application
// ============================================================================

// ----------------------------------------------------------------------------
// Constants
// ----------------------------------------------------------------------------
const TABLE_WIDTH = 240;
const ROW_HEIGHT = 28;
const HEADER_HEIGHT = 36;
const TABLE_GAP_X = 80;
const TABLE_GAP_Y = 60;
const GRID_COLS = 5;

// ----------------------------------------------------------------------------
// DOM Elements
// ----------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const sqlInput = $('sqlInput');
const sqlDrawer = $('sqlDrawer');
const statusEl = $('status');
const graphEl = $('graph');
const svgEl = $('erdSvg');
const minimapEl = $('minimap');
const minimapSvg = $('minimapSvg');
const minimapViewport = $('minimapViewport');

// ----------------------------------------------------------------------------
// State
// ----------------------------------------------------------------------------
const state = {
  isDark: localStorage.getItem('erdTheme') !== 'light',
  drawerOpen: false,
  schema: null,
  tablePositions: new Map(),
  tableRelationships: new Map(),
  selectedTable: null,
  viewBox: { x: 0, y: 0, w: 1200, h: 800 },
  // Interaction state
  isPanning: false,
  isDragging: false,
  draggedTable: null,
  dragOffset: { x: 0, y: 0 },
  panStart: { x: 0, y: 0 },
  // Content bounds
  contentBounds: { x: 0, y: 0, w: 0, h: 0 },
};

// ----------------------------------------------------------------------------
// Theme
// ----------------------------------------------------------------------------
function applyTheme(dark) {
  state.isDark = dark;
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  $('themeIcon').textContent = dark ? '\u2600' : '\u263E';
  $('themeBtn').title = dark ? 'Switch to light mode' : 'Switch to dark mode';
  localStorage.setItem('erdTheme', dark ? 'dark' : 'light');
  if (state.schema) renderERD(true);
}

function getThemeColors() {
  const colors = state.isDark ? {
    bg: '#1a1c24', grid: '#2a2d38', tableBg: '#282a36', tableBorder: '#3d4152',
    headerBg: '#3b82f6', headerText: '#ffffff', rowText: '#e2e8f0',
    typeText: '#94a3b8', pkBg: '#eab308', pkText: '#000000',
    fkBg: '#8b5cf6', fkText: '#ffffff', lineColor: '#64748b',
  } : {
    bg: '#f8fafc', grid: '#e2e8f0', tableBg: '#ffffff', tableBorder: '#cbd5e1',
    headerBg: '#3b82f6', headerText: '#ffffff', rowText: '#1e293b',
    typeText: '#64748b', pkBg: '#eab308', pkText: '#000000',
    fkBg: '#8b5cf6', fkText: '#ffffff', lineColor: '#94a3b8',
  };
  return colors;
}

// ----------------------------------------------------------------------------
// UI Helpers
// ----------------------------------------------------------------------------
function setStatus(msg, type = '') {
  statusEl.textContent = msg;
  statusEl.className = `status ${type}`;
}

function setDrawer(open) {
  state.drawerOpen = open;
  sqlDrawer.classList.toggle('open', open);
  sqlDrawer.setAttribute('aria-hidden', String(!open));
  $('toggleSqlBtn').classList.toggle('btn-primary', open);
  if (open) sqlInput.focus();
}

// ----------------------------------------------------------------------------
// SQL Parser
// ----------------------------------------------------------------------------
function normalizeId(raw) {
  return raw ? raw.replace(/^[`"'\[]+|[`"'\]]+$/g, '').trim() : '';
}

function splitStatements(sql) {
  const stmts = [];
  let cur = '', depth = 0, inStr = false, strChar = '';
  
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (inStr) {
      cur += ch;
      if (ch === strChar && sql[i - 1] !== '\\') inStr = false;
    } else if ("'\"`".includes(ch)) {
      inStr = true;
      strChar = ch;
      cur += ch;
    } else if (ch === '(') {
      depth++;
      cur += ch;
    } else if (ch === ')') {
      depth--;
      cur += ch;
    } else if (ch === ';' && depth === 0) {
      if (cur.trim()) stmts.push(cur.trim());
      cur = '';
    } else if (ch === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i++;
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) stmts.push(cur.trim());
  return stmts;
}

function splitCommaTopLevel(text) {
  const parts = [];
  let cur = '', depth = 0, inStr = false, strChar = '';
  
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      cur += ch;
      if (ch === strChar && text[i - 1] !== '\\') inStr = false;
    } else if ("'\"`".includes(ch)) {
      inStr = true;
      strChar = ch;
      cur += ch;
    } else if (ch === '(') {
      depth++;
      cur += ch;
    } else if (ch === ')') {
      depth--;
      cur += ch;
    } else if (ch === ',' && depth === 0) {
      parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function parseCreateTable(stmt) {
  const match = stmt.match(
    /CREATE\s+(?:TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([`"'\[]?\w+[`"'\]]?)\s*\((.+)\)/is
  );
  if (!match) return null;

  const name = normalizeId(match[1]);
  const body = match[2];
  const columns = [];
  const foreignKeys = [];
  let pkCols = [];

  for (const chunk of splitCommaTopLevel(body)) {
    const upper = chunk.trim().toUpperCase();

    // Table-level PRIMARY KEY
    if (upper.startsWith('PRIMARY KEY')) {
      const pm = chunk.match(/PRIMARY\s+KEY\s*\(([^)]+)\)/i);
      if (pm) pkCols = pm[1].split(',').map(c => normalizeId(c.trim()));
      continue;
    }

    // FOREIGN KEY constraint
    if (upper.startsWith('FOREIGN KEY') || upper.startsWith('CONSTRAINT')) {
      const fm = chunk.match(
        /(?:CONSTRAINT\s+\S+\s+)?FOREIGN\s+KEY\s*\(([^)]+)\)\s*REFERENCES\s+([`"'\[]?\w+[`"'\]]?)\s*\(([^)]+)\)/i
      );
      if (fm) {
        foreignKeys.push({
          fromCols: fm[1].split(',').map(c => normalizeId(c.trim())),
          toTable: normalizeId(fm[2]),
          toCols: fm[3].split(',').map(c => normalizeId(c.trim())),
        });
      }
      continue;
    }

    // Skip other constraints
    if (/^(UNIQUE|CHECK|INDEX)/i.test(chunk.trim())) continue;

    // Column definition
    const colMatch = chunk.trim().match(/^([`"'\[]?\w+[`"'\]]?)\s*(\w+(?:\s*\([^)]*\))?)?(.*)$/is);
    if (!colMatch) continue;

    const colName = normalizeId(colMatch[1]);
    const colType = (colMatch[2] || 'TEXT').toUpperCase().split('(')[0].trim();
    const rest = (colMatch[3] || '').toUpperCase();
    const isPrimary = /\bPRIMARY\s+KEY\b/.test(rest);
    const notNull = /\bNOT\s+NULL\b/.test(rest);
    const unique = /\bUNIQUE\b/.test(rest) && !isPrimary;

    // Inline FK
    const inlineFk = chunk.match(/REFERENCES\s+([`"'\[]?\w+[`"'\]]?)\s*\(([^)]+)\)/i);
    if (inlineFk) {
      foreignKeys.push({
        fromCols: [colName],
        toTable: normalizeId(inlineFk[1]),
        toCols: inlineFk[2].split(',').map(c => normalizeId(c.trim())),
      });
    }

    columns.push({ name: colName, type: colType, isPrimary, notNull, unique });
  }

  // Apply table-level PK
  columns.forEach(col => {
    if (pkCols.includes(col.name)) col.isPrimary = true;
  });

  return { name, columns, foreignKeys };
}

function parseSQL(sql) {
  const tables = new Map();
  
  for (const stmt of splitStatements(sql)) {
    const upper = stmt.trimStart().toUpperCase();
    if (upper.startsWith('CREATE') && upper.includes('TABLE')) {
      const table = parseCreateTable(stmt);
      if (table) tables.set(table.name, table);
    }
  }
  
  return { tables };
}

// ----------------------------------------------------------------------------
// Layout
// ----------------------------------------------------------------------------
function calculateTableHeight(table) {
  return HEADER_HEIGHT + table.columns.length * ROW_HEIGHT;
}

function layoutTables(tables) {
  const positions = new Map();
  const tableList = Array.from(tables.values());
  
  if (tableList.length === 0) return positions;

  // Group into rows
  const rows = [];
  for (let i = 0; i < tableList.length; i += GRID_COLS) {
    rows.push(tableList.slice(i, i + GRID_COLS));
  }

  let currentY = 40;
  for (const row of rows) {
    const maxHeight = Math.max(...row.map(calculateTableHeight));
    
    row.forEach((table, col) => {
      if (state.tablePositions.has(table.name)) {
        positions.set(table.name, state.tablePositions.get(table.name));
      } else {
        positions.set(table.name, { x: 40 + col * (TABLE_WIDTH + TABLE_GAP_X), y: currentY });
      }
    });
    
    currentY += maxHeight + TABLE_GAP_Y;
  }

  return positions;
}

function buildRelationshipMap(tables) {
  const relationships = new Map();
  
  for (const [, table] of tables) {
    if (!relationships.has(table.name)) {
      relationships.set(table.name, new Set());
    }
    
    for (const fk of table.foreignKeys) {
      if (tables.has(fk.toTable)) {
        relationships.get(table.name).add(fk.toTable);
        if (!relationships.has(fk.toTable)) {
          relationships.set(fk.toTable, new Set());
        }
        relationships.get(fk.toTable).add(table.name);
      }
    }
  }
  
  return relationships;
}

// ----------------------------------------------------------------------------
// SVG Helpers
// ----------------------------------------------------------------------------
function svg(tag, attrs = {}) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) {
    el.setAttribute(key, value);
  }
  return el;
}

function screenToSVG(screenX, screenY) {
  const rect = svgEl.getBoundingClientRect();
  return {
    x: state.viewBox.x + (screenX - rect.left) / rect.width * state.viewBox.w,
    y: state.viewBox.y + (screenY - rect.top) / rect.height * state.viewBox.h,
  };
}

// ----------------------------------------------------------------------------
// Render Table
// ----------------------------------------------------------------------------
function renderTable(table, x, y, colors, fkCols, isHighlighted, isDimmed) {
  const height = calculateTableHeight(table);
  const g = svg('g', {
    class: 'erd-table-group',
    'data-table': table.name,
    transform: `translate(${x}, ${y})`,
    style: isDimmed ? 'opacity: 0.3' : 'opacity: 1',
  });

  // Shadow
  g.appendChild(svg('rect', {
    x: 3, y: 3, width: TABLE_WIDTH, height, rx: 6, fill: 'rgba(0,0,0,0.2)',
  }));

  // Highlight border
  if (isHighlighted) {
    g.appendChild(svg('rect', {
      x: -3, y: -3, width: TABLE_WIDTH + 6, height: height + 6,
      rx: 8, fill: 'none', stroke: '#3b82f6', 'stroke-width': 3,
    }));
  }

  // Main container
  g.appendChild(svg('rect', {
    x: 0, y: 0, width: TABLE_WIDTH, height, rx: 6,
    fill: colors.tableBg, stroke: colors.tableBorder, 'stroke-width': 1,
  }));

  // Header
  g.appendChild(svg('rect', {
    x: 0, y: 0, width: TABLE_WIDTH, height: HEADER_HEIGHT, rx: 6, fill: colors.headerBg,
  }));
  g.appendChild(svg('rect', {
    x: 0, y: HEADER_HEIGHT - 6, width: TABLE_WIDTH, height: 6, fill: colors.headerBg,
  }));

  // Table name
  const nameText = svg('text', {
    x: 12, y: HEADER_HEIGHT / 2 + 5, fill: colors.headerText,
    'font-family': 'Inter, system-ui, sans-serif', 'font-size': '13', 'font-weight': '600',
  });
  nameText.textContent = table.name;
  g.appendChild(nameText);

  // Columns
  table.columns.forEach((col, i) => {
    const rowY = HEADER_HEIGHT + i * ROW_HEIGHT;

    // Separator
    if (i > 0) {
      g.appendChild(svg('line', {
        x1: 0, y1: rowY, x2: TABLE_WIDTH, y2: rowY,
        stroke: colors.tableBorder, 'stroke-width': 1,
      }));
    }

    let badgeX = 12;

    // PK Badge
    if (col.isPrimary) {
      g.appendChild(svg('rect', { x: badgeX, y: rowY + 7, width: 20, height: 14, rx: 2, fill: colors.pkBg }));
      const pkText = svg('text', {
        x: badgeX + 10, y: rowY + 17, fill: colors.pkText,
        'font-family': 'Inter, system-ui, sans-serif', 'font-size': '9',
        'font-weight': '700', 'text-anchor': 'middle',
      });
      pkText.textContent = 'PK';
      g.appendChild(pkText);
      badgeX += 24;
    }

    // FK Badge
    if (fkCols.has(col.name)) {
      g.appendChild(svg('rect', { x: badgeX, y: rowY + 7, width: 18, height: 14, rx: 2, fill: colors.fkBg }));
      const fkText = svg('text', {
        x: badgeX + 9, y: rowY + 17, fill: colors.fkText,
        'font-family': 'Inter, system-ui, sans-serif', 'font-size': '9',
        'font-weight': '700', 'text-anchor': 'middle',
      });
      fkText.textContent = 'FK';
      g.appendChild(fkText);
      badgeX += 22;
    }

    // Column name
    const maxLen = col.isPrimary || fkCols.has(col.name) ? 14 : 18;
    const colNameText = svg('text', {
      x: badgeX + 4, y: rowY + 18, fill: colors.rowText,
      'font-family': 'Inter, system-ui, sans-serif', 'font-size': '12', 'font-weight': '500',
    });
    colNameText.textContent = col.name.length > maxLen ? col.name.slice(0, maxLen) + '...' : col.name;
    g.appendChild(colNameText);

    // Column type
    const typeText = svg('text', {
      x: TABLE_WIDTH - 12, y: rowY + 18, fill: colors.typeText,
      'font-family': 'Inter, system-ui, sans-serif', 'font-size': '11', 'text-anchor': 'end',
    });
    typeText.textContent = col.type + (col.notNull ? '' : '?');
    g.appendChild(typeText);
  });

  return g;
}

// ----------------------------------------------------------------------------
// Render Relationships
// ----------------------------------------------------------------------------
function drawCrowsFoot(g, tableEdgeX, y, awayDir, isMany, color, width = 2) {
  const sign = awayDir === 'right' ? 1 : -1;
  const len = 16, spread = 8;
  const convergeX = tableEdgeX + sign * len;

  if (isMany) {
    // Three prongs converging
    [- spread, 0, spread].forEach(dy => {
      g.appendChild(svg('line', {
        x1: tableEdgeX, y1: y + dy, x2: convergeX, y2: y,
        stroke: color, 'stroke-width': width, 'stroke-linecap': 'round',
      }));
    });
  } else {
    // Single line with bar
    g.appendChild(svg('line', {
      x1: tableEdgeX, y1: y, x2: convergeX, y2: y,
      stroke: color, 'stroke-width': width, 'stroke-linecap': 'round',
    }));
    g.appendChild(svg('line', {
      x1: tableEdgeX + sign * 5, y1: y - spread, x2: tableEdgeX + sign * 5, y2: y + spread,
      stroke: color, 'stroke-width': width, 'stroke-linecap': 'round',
    }));
  }

  return convergeX;
}

function renderRelationship(fromTable, toTable, fk, positions, colors, isHighlighted, isDimmed) {
  const g = svg('g', { class: 'erd-relationship', 'data-from': fromTable.name, 'data-to': toTable.name });

  const color = isHighlighted ? '#3b82f6' : (isDimmed ? colors.lineColor + '40' : colors.lineColor);
  const width = isHighlighted ? 3 : 2;

  const fromPos = positions.get(fromTable.name);
  const toPos = positions.get(toTable.name);
  const fromCol = fk.fromCols[0];
  const toCol = fk.toCols[0];

  const fromColIdx = fromTable.columns.findIndex(c => c.name === fromCol);
  const toColIdx = toTable.columns.findIndex(c => c.name === toCol);
  if (fromColIdx === -1 || toColIdx === -1) return g;

  const fromColY = fromPos.y + HEADER_HEIGHT + fromColIdx * ROW_HEIGHT + ROW_HEIGHT / 2;
  const toColY = toPos.y + HEADER_HEIGHT + toColIdx * ROW_HEIGHT + ROW_HEIGHT / 2;

  // Determine connection sides
  const fromCenter = fromPos.x + TABLE_WIDTH / 2;
  const toCenter = toPos.x + TABLE_WIDTH / 2;
  const fromLeft = fromCenter > toCenter;

  const fromX = fromLeft ? fromPos.x : fromPos.x + TABLE_WIDTH;
  const toX = fromLeft ? toPos.x + TABLE_WIDTH : toPos.x;
  const fromDir = fromLeft ? 'left' : 'right';
  const toDir = fromLeft ? 'right' : 'left';

  // Cardinality
  const toColumn = toTable.columns.find(c => c.name === toCol);
  const fromColumn = fromTable.columns.find(c => c.name === fromCol);
  const toIsOne = toColumn && (toColumn.isPrimary || toColumn.unique);
  const fromIsOne = fromColumn && (fromColumn.isPrimary || fromColumn.unique);

  // Draw crow's feet
  const fromConverge = drawCrowsFoot(g, fromX, fromColY, fromDir, !fromIsOne, color, width);
  const toConverge = drawCrowsFoot(g, toX, toColY, toDir, !toIsOne, color, width);

  // Curved line
  const offset = Math.min(60, Math.abs(toConverge - fromConverge) / 3);
  const fromOffset = fromDir === 'right' ? offset : -offset;
  const toOffset = toDir === 'left' ? -offset : offset;

  g.appendChild(svg('path', {
    d: `M ${fromConverge} ${fromColY} C ${fromConverge + fromOffset} ${fromColY}, ${toConverge + toOffset} ${toColY}, ${toConverge} ${toColY}`,
    fill: 'none', stroke: color, 'stroke-width': width,
  }));

  return g;
}

// ----------------------------------------------------------------------------
// Main Render
// ----------------------------------------------------------------------------
function renderERD(preserveViewBox = false) {
  if (!state.schema) return;

  const colors = getThemeColors();
  const savedViewBox = preserveViewBox ? { ...state.viewBox } : null;

  svgEl.innerHTML = '';

  // Defs & Background
  const defs = svg('defs');
  const pattern = svg('pattern', { id: 'grid', width: 20, height: 20, patternUnits: 'userSpaceOnUse' });
  pattern.appendChild(svg('circle', { cx: 10, cy: 10, r: 1, fill: colors.grid }));
  defs.appendChild(pattern);
  svgEl.appendChild(defs);

  svgEl.appendChild(svg('rect', { width: '100%', height: '100%', fill: colors.bg }));
  svgEl.appendChild(svg('rect', { width: '100%', height: '100%', fill: 'url(#grid)' }));

  const mainGroup = svg('g', { id: 'mainGroup' });
  svgEl.appendChild(mainGroup);

  // Layout
  const positions = layoutTables(state.schema.tables);
  state.tablePositions = positions;
  state.tableRelationships = buildRelationshipMap(state.schema.tables);

  const connected = state.selectedTable
    ? state.tableRelationships.get(state.selectedTable) || new Set()
    : new Set();

  // Build FK columns set per table
  const tableFkCols = new Map();
  for (const [, table] of state.schema.tables) {
    tableFkCols.set(table.name, new Set(table.foreignKeys.flatMap(fk => fk.fromCols)));
  }

  // Render tables first (behind relationships)
  const tablesGroup = svg('g', { id: 'tables' });
  mainGroup.appendChild(tablesGroup);

  for (const [, table] of state.schema.tables) {
    const pos = positions.get(table.name);
    if (!pos) continue;

    const isHighlighted = state.selectedTable === table.name;
    const isDimmed = state.selectedTable && !isHighlighted && !connected.has(table.name);

    tablesGroup.appendChild(renderTable(table, pos.x, pos.y, colors, tableFkCols.get(table.name), isHighlighted, isDimmed));
  }

  // Render relationships on top
  const relsGroup = svg('g', { id: 'relationships' });
  mainGroup.appendChild(relsGroup);

  for (const [, table] of state.schema.tables) {
    for (const fk of table.foreignKeys) {
      const toTable = state.schema.tables.get(fk.toTable);
      if (!toTable) continue;

      const isHighlighted = state.selectedTable && (table.name === state.selectedTable || fk.toTable === state.selectedTable);
      const isDimmed = state.selectedTable && !isHighlighted;

      relsGroup.appendChild(renderRelationship(table, toTable, fk, positions, colors, isHighlighted, isDimmed));
    }
  }

  // ViewBox
  if (savedViewBox) {
    state.viewBox = savedViewBox;
  } else {
    const rect = svgEl.getBoundingClientRect();
    state.viewBox = { x: -20, y: -20, w: rect.width || 1200, h: rect.height || 800 };
  }
  svgEl.setAttribute('viewBox', `${state.viewBox.x} ${state.viewBox.y} ${state.viewBox.w} ${state.viewBox.h}`);

  // Update minimap
  renderMinimap();
}

// ----------------------------------------------------------------------------
// Render SQL
// ----------------------------------------------------------------------------
function renderSQL(sql, quiet = false) {
  if (!sql?.trim()) {
    setStatus('No SQL provided.', 'err');
    return;
  }

  const schema = parseSQL(sql);
  if (schema.tables.size === 0) {
    setStatus('No CREATE TABLE statements found.', 'err');
    return;
  }

  state.schema = schema;
  state.tablePositions = new Map();
  state.selectedTable = null;
  renderERD();

  if (!quiet) {
    const fkCount = Array.from(schema.tables.values()).reduce((sum, t) => sum + t.foreignKeys.length, 0);
    setStatus(`Rendered ${schema.tables.size} tables, ${fkCount} relationships.`, 'ok');
    setDrawer(false);
  }
}

// ----------------------------------------------------------------------------
// Pan & Zoom
// ----------------------------------------------------------------------------
svgEl.addEventListener('mousedown', (e) => {
  state.isDragging = false;

  const tableGroup = e.target.closest('.erd-table-group');
  if (tableGroup) {
    const tableName = tableGroup.getAttribute('data-table');
    const pos = state.tablePositions.get(tableName);
    if (pos) {
      state.draggedTable = tableName;
      const pt = screenToSVG(e.clientX, e.clientY);
      state.dragOffset = { x: pt.x - pos.x, y: pt.y - pos.y };
      graphEl.style.cursor = 'grabbing';
      e.preventDefault();
      e.stopPropagation();
      return;
    }
  }

  state.isPanning = true;
  state.panStart = { x: e.clientX, y: e.clientY };
  graphEl.style.cursor = 'grabbing';
  e.preventDefault();
});

svgEl.addEventListener('mousemove', (e) => {
  if (state.draggedTable) {
    state.isDragging = true;
    const pt = screenToSVG(e.clientX, e.clientY);
    state.tablePositions.set(state.draggedTable, {
      x: pt.x - state.dragOffset.x,
      y: pt.y - state.dragOffset.y,
    });
    renderERD(true);
    e.preventDefault();
    return;
  }

  if (state.isPanning) {
    state.isDragging = true;
    const dx = e.clientX - state.panStart.x;
    const dy = e.clientY - state.panStart.y;
    state.viewBox.x -= dx;
    state.viewBox.y -= dy;
    svgEl.setAttribute('viewBox', `${state.viewBox.x} ${state.viewBox.y} ${state.viewBox.w} ${state.viewBox.h}`);
    state.panStart = { x: e.clientX, y: e.clientY };
    updateMinimapViewport();
    e.preventDefault();
  }
});

svgEl.addEventListener('mouseup', (e) => {
  if (!state.isDragging && state.draggedTable) {
    state.selectedTable = state.selectedTable === state.draggedTable ? null : state.draggedTable;
    renderERD(true);
  }

  if (!state.isDragging && !state.draggedTable && state.selectedTable) {
    if (!e.target.closest('.erd-table-group')) {
      state.selectedTable = null;
      renderERD(true);
    }
  }

  state.isPanning = false;
  state.draggedTable = null;
  state.isDragging = false;
  graphEl.style.cursor = 'grab';
});

svgEl.addEventListener('mouseleave', () => {
  state.isPanning = false;
  state.draggedTable = null;
  state.isDragging = false;
  graphEl.style.cursor = 'grab';
});

svgEl.addEventListener('wheel', (e) => {
  e.preventDefault();
  const factor = e.deltaY > 0 ? 1.1 : 0.9;
  const pt = screenToSVG(e.clientX, e.clientY);

  state.viewBox.x = pt.x - (pt.x - state.viewBox.x) * factor;
  state.viewBox.y = pt.y - (pt.y - state.viewBox.y) * factor;
  state.viewBox.w *= factor;
  state.viewBox.h *= factor;

  svgEl.setAttribute('viewBox', `${state.viewBox.x} ${state.viewBox.y} ${state.viewBox.w} ${state.viewBox.h}`);
  updateMinimapViewport();
}, { passive: false });

// ----------------------------------------------------------------------------
// Minimap
// ----------------------------------------------------------------------------
function calculateContentBounds() {
  if (!state.schema || state.schema.tables.size === 0) {
    return { x: 0, y: 0, w: 1200, h: 800 };
  }

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [, table] of state.schema.tables) {
    const pos = state.tablePositions.get(table.name);
    if (!pos) continue;
    const height = calculateTableHeight(table);
    minX = Math.min(minX, pos.x);
    minY = Math.min(minY, pos.y);
    maxX = Math.max(maxX, pos.x + TABLE_WIDTH);
    maxY = Math.max(maxY, pos.y + height);
  }

  if (minX === Infinity) return { x: 0, y: 0, w: 1200, h: 800 };

  const padding = 40;
  return {
    x: minX - padding,
    y: minY - padding,
    w: maxX - minX + padding * 2,
    h: maxY - minY + padding * 2,
  };
}

function renderMinimap() {
  if (!state.schema || state.schema.tables.size === 0) {
    minimapEl.classList.remove('visible');
    return;
  }

  minimapEl.classList.add('visible');
  const colors = getThemeColors();
  const bounds = state.contentBounds = calculateContentBounds();

  // Get minimap dimensions
  const minimapRect = minimapEl.getBoundingClientRect();
  const minimapWidth = minimapRect.width || 120;
  const minimapHeight = minimapRect.height || 600;

  // Calculate scale to fit content, preserving aspect ratio
  const scaleX = minimapWidth / bounds.w;
  const scaleY = minimapHeight / bounds.h;
  const scale = Math.min(scaleX, scaleY) * 0.9; // 90% to add some padding

  // Calculate centered viewBox
  const scaledW = minimapWidth / scale;
  const scaledH = minimapHeight / scale;
  const viewX = bounds.x + bounds.w / 2 - scaledW / 2;
  const viewY = bounds.y + bounds.h / 2 - scaledH / 2;

  minimapSvg.innerHTML = '';
  minimapSvg.setAttribute('viewBox', `${viewX} ${viewY} ${scaledW} ${scaledH}`);

  // Background
  minimapSvg.appendChild(svg('rect', {
    x: viewX, y: viewY, width: scaledW, height: scaledH, fill: colors.bg,
  }));

  // Simplified relationships (straight lines) - draw first
  for (const [, table] of state.schema.tables) {
    for (const fk of table.foreignKeys) {
      const toTable = state.schema.tables.get(fk.toTable);
      if (!toTable) continue;

      const fromPos = state.tablePositions.get(table.name);
      const toPos = state.tablePositions.get(fk.toTable);
      if (!fromPos || !toPos) continue;

      const fromX = fromPos.x + TABLE_WIDTH / 2;
      const fromY = fromPos.y + calculateTableHeight(table) / 2;
      const toX = toPos.x + TABLE_WIDTH / 2;
      const toY = toPos.y + calculateTableHeight(toTable) / 2;

      minimapSvg.appendChild(svg('line', {
        x1: fromX, y1: fromY, x2: toX, y2: toY,
        stroke: colors.lineColor, 'stroke-width': 3, 'stroke-opacity': 0.5,
      }));
    }
  }

  // Simplified tables (just rectangles)
  for (const [, table] of state.schema.tables) {
    const pos = state.tablePositions.get(table.name);
    if (!pos) continue;
    const height = calculateTableHeight(table);

    // Table body
    minimapSvg.appendChild(svg('rect', {
      x: pos.x, y: pos.y, width: TABLE_WIDTH, height, rx: 4,
      fill: colors.tableBg, stroke: colors.tableBorder, 'stroke-width': 1,
    }));

    // Header highlight
    minimapSvg.appendChild(svg('rect', {
      x: pos.x, y: pos.y, width: TABLE_WIDTH, height: HEADER_HEIGHT, rx: 4,
      fill: colors.headerBg,
    }));
    minimapSvg.appendChild(svg('rect', {
      x: pos.x, y: pos.y + HEADER_HEIGHT - 4, width: TABLE_WIDTH, height: 4,
      fill: colors.headerBg,
    }));
  }

  // Store scale info for viewport calculation
  state.minimapScale = scale;
  state.minimapViewBox = { x: viewX, y: viewY, w: scaledW, h: scaledH };

  updateMinimapViewport();
}

function updateMinimapViewport() {
  if (!state.schema || state.schema.tables.size === 0 || !state.minimapScale) return;

  const minimapRect = minimapEl.getBoundingClientRect();
  const scale = state.minimapScale;
  const mvb = state.minimapViewBox;

  // Calculate viewport position and size in minimap pixels
  const vpLeft = (state.viewBox.x - mvb.x) * scale;
  const vpTop = (state.viewBox.y - mvb.y) * scale;
  const vpWidth = state.viewBox.w * scale;
  const vpHeight = state.viewBox.h * scale;

  minimapViewport.style.left = `${Math.max(0, vpLeft)}px`;
  minimapViewport.style.top = `${Math.max(0, vpTop)}px`;
  minimapViewport.style.width = `${Math.min(vpWidth, minimapRect.width)}px`;
  minimapViewport.style.height = `${Math.min(vpHeight, minimapRect.height)}px`;
}

// ----------------------------------------------------------------------------
// Export Functions
// ----------------------------------------------------------------------------
function getExportSVG() {
  if (!state.schema) return null;

  // Clone SVG and prepare for export
  const clone = svgEl.cloneNode(true);
  
  // Calculate bounding box of content
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [, table] of state.schema.tables) {
    const pos = state.tablePositions.get(table.name);
    if (!pos) continue;
    const height = calculateTableHeight(table);
    minX = Math.min(minX, pos.x);
    minY = Math.min(minY, pos.y);
    maxX = Math.max(maxX, pos.x + TABLE_WIDTH);
    maxY = Math.max(maxY, pos.y + height);
  }

  const padding = 40;
  const width = maxX - minX + padding * 2;
  const height = maxY - minY + padding * 2;

  clone.setAttribute('viewBox', `${minX - padding} ${minY - padding} ${width} ${height}`);
  clone.setAttribute('width', width);
  clone.setAttribute('height', height);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');

  // Embed styles for standalone SVG
  const colors = getThemeColors();
  const styleEl = document.createElementNS('http://www.w3.org/2000/svg', 'style');
  styleEl.textContent = `
    .erd-table-group { font-family: Inter, system-ui, sans-serif; }
    text { font-family: Inter, system-ui, sans-serif; }
  `;
  clone.insertBefore(styleEl, clone.firstChild);

  return { svg: clone, width, height };
}

function exportAsSVG() {
  const result = getExportSVG();
  if (!result) {
    setStatus('Nothing to export.', 'err');
    return;
  }

  const svgData = new XMLSerializer().serializeToString(result.svg);
  const blob = new Blob([svgData], { type: 'image/svg+xml' });
  downloadBlob(blob, 'erd-diagram.svg');
  setStatus('Exported as SVG.', 'ok');
}

function exportAsPNG() {
  const result = getExportSVG();
  if (!result) {
    setStatus('Nothing to export.', 'err');
    return;
  }

  const scale = 2; // Higher resolution
  const canvas = document.createElement('canvas');
  canvas.width = result.width * scale;
  canvas.height = result.height * scale;
  const ctx = canvas.getContext('2d');

  const img = new Image();
  const svgData = new XMLSerializer().serializeToString(result.svg);
  const svgBlob = new Blob([svgData], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);

  img.onload = () => {
    ctx.scale(scale, scale);
    ctx.fillStyle = getThemeColors().bg;
    ctx.fillRect(0, 0, result.width, result.height);
    ctx.drawImage(img, 0, 0);
    URL.revokeObjectURL(url);

    canvas.toBlob((blob) => {
      downloadBlob(blob, 'erd-diagram.png');
      setStatus('Exported as PNG.', 'ok');
    }, 'image/png');
  };

  img.onerror = () => {
    URL.revokeObjectURL(url);
    setStatus('Failed to export PNG.', 'err');
  };

  img.src = url;
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// ----------------------------------------------------------------------------
// Event Handlers
// ----------------------------------------------------------------------------
$('themeBtn').addEventListener('click', () => applyTheme(!state.isDark));
$('toggleSqlBtn').addEventListener('click', () => setDrawer(!state.drawerOpen));
$('renderBtn').addEventListener('click', () => renderSQL(sqlInput.value));
$('clearBtn').addEventListener('click', () => {
  sqlInput.value = '';
  svgEl.innerHTML = '';
  state.schema = null;
  state.tablePositions = new Map();
  setStatus('Cleared.');
});
$('fitBtn').addEventListener('click', () => {
  if (state.schema) {
    const rect = svgEl.getBoundingClientRect();
    state.viewBox = { x: -20, y: -20, w: rect.width || 1200, h: rect.height || 800 };
    svgEl.setAttribute('viewBox', `${state.viewBox.x} ${state.viewBox.y} ${state.viewBox.w} ${state.viewBox.h}`);
    updateMinimapViewport();
  }
});

sqlInput.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault();
    renderSQL(sqlInput.value);
  }
});

document.addEventListener('keydown', (e) => {
  if (e.target === sqlInput) return;
  if (e.key === 't' || e.key === 'T') setDrawer(!state.drawerOpen);
});

// Minimap navigation
minimapEl.addEventListener('mousedown', (e) => {
  if (!state.schema || !state.minimapScale) return;
  
  const rect = minimapEl.getBoundingClientRect();
  const scale = state.minimapScale;
  const mvb = state.minimapViewBox;
  
  // Convert click position to content coordinates
  const clickX = mvb.x + (e.clientX - rect.left) / scale;
  const clickY = mvb.y + (e.clientY - rect.top) / scale;
  
  // Center the viewBox on the clicked position
  state.viewBox.x = clickX - state.viewBox.w / 2;
  state.viewBox.y = clickY - state.viewBox.h / 2;
  
  svgEl.setAttribute('viewBox', `${state.viewBox.x} ${state.viewBox.y} ${state.viewBox.w} ${state.viewBox.h}`);
  updateMinimapViewport();
  e.stopPropagation();
});

// Export menu
const exportMenu = $('exportMenu');
$('exportBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  exportMenu.classList.toggle('open');
});

document.addEventListener('click', (e) => {
  if (!e.target.closest('#exportBtn') && !e.target.closest('#exportMenu')) {
    exportMenu.classList.remove('open');
  }
});

exportMenu.addEventListener('click', (e) => {
  const format = e.target.dataset.format;
  if (format === 'svg') exportAsSVG();
  else if (format === 'png') exportAsPNG();
  exportMenu.classList.remove('open');
});

// File upload
$('uploadBtn').addEventListener('click', () => $('fileInput').click());
$('fileInput').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = (event) => {
    sqlInput.value = event.target.result;
    renderSQL(event.target.result);
  };
  reader.onerror = () => setStatus('Failed to read file.', 'err');
  reader.readAsText(file);
  e.target.value = ''; // Reset for same file
});

// ----------------------------------------------------------------------------
// Sample SQL
// ----------------------------------------------------------------------------
const SAMPLE_SQL = `CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  email VARCHAR(255) UNIQUE,
  created_at DATETIME
);

CREATE TABLE posts (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  title VARCHAR(255) NOT NULL,
  content TEXT,
  published_at DATETIME
);

CREATE TABLE comments (
  id INTEGER PRIMARY KEY,
  post_id INTEGER NOT NULL REFERENCES posts(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  created_at DATETIME
);`;

// ----------------------------------------------------------------------------
// Initialize
// ----------------------------------------------------------------------------
applyTheme(state.isDark);
sqlInput.value = SAMPLE_SQL;
renderSQL(SAMPLE_SQL, true);
