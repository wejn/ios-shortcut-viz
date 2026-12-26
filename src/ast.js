/**
 * Transforms a decoded iOS Shortcut plist into a structured AST with:
 * - Metadata (icon color, surfaces, input types, import questions, signing)
 * - Control-flow tree (If/Otherwise, Choose from Menu, Repeat, Repeat with Each)
 * - UTF-16-accurate WFTextTokenString splitting & Magic Variable UUID links
 * - Rich parameter summaries and collapsible detail entries (headers, bodies, dicts)
 */

import {
  CALENDAR_UNITS,
  CONDITION_LABELS,
  friendlyContentItem,
  friendlyWorkflowType,
  lookupAction,
  resolveIconColor,
} from './catalog.js';

const INTERNAL_PARAM_KEYS = new Set([
  'UUID',
  'GroupingIdentifier',
  'WFControlFlowMode',
  'CustomOutputName',
  'AppIntentDescriptor',
  'IntentAppDefinition',
]);

function sanitizeForJson(value) {
  if (value instanceof Uint8Array) {
    return `<binary ${value.length} bytes>`;
  }
  if (Array.isArray(value)) return value.map(sanitizeForJson);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = sanitizeForJson(v);
    }
    return out;
  }
  return value;
}

function formatAggrandizement(agg) {
  if (!agg || typeof agg !== 'object') return null;
  switch (agg.Type) {
    case 'WFCoercionVariableAggrandizement':
      return `as ${friendlyContentItem(agg.CoercionItemClass)}`;
    case 'WFPropertyVariableAggrandizement':
      return agg.PropertyName || null;
    case 'WFDictionaryValueVariableAggrandizement':
      return agg.DictionaryKey ? `["${agg.DictionaryKey}"]` : null;
    case 'WFDateFormatVariableAggrandizement':
      return agg.WFDateFormatStyle || agg.WFDateFormat || 'Formatted Date';
    default:
      return null;
  }
}

export function resolveAttachment(att, uuidMap) {
  if (!att || typeof att !== 'object') return null;
  // Unwrap WFTextTokenAttachment or { Type: 'Variable', Variable: { ... } }
  let val = att;
  if (val.WFSerializationType === 'WFTextTokenAttachment' && val.Value) {
    val = val.Value;
  } else if (val.Type === 'Variable' && val.Variable) {
    return resolveAttachment(val.Variable, uuidMap);
  }
  if (!val || typeof val !== 'object') return null;

  const aggs = Array.isArray(val.Aggrandizements)
    ? val.Aggrandizements.map(formatAggrandizement).filter(Boolean)
    : [];

  let kind = 'var';
  let label = val.VariableName || val.OutputName || val.Type || 'Variable';
  let uuid = null;
  let step = null;

  switch (val.Type) {
    case 'ExtensionInput':
      kind = 'input';
      label = 'Shortcut Input';
      break;
    case 'Clipboard':
      kind = 'clipboard';
      label = 'Clipboard';
      break;
    case 'CurrentDate':
      kind = 'date';
      label = 'Current Date';
      break;
    case 'DeviceDetails':
      kind = 'device';
      label = 'Device Details';
      break;
    case 'CurrentApp':
      kind = 'app';
      label = 'Current App';
      break;
    case 'Ask':
      kind = 'ask';
      label = val.Prompt ? `Ask: ${val.Prompt}` : 'Ask Each Time';
      break;
    case 'ActionOutput': {
      kind = 'output';
      uuid = val.OutputUUID || null;
      const target = uuid ? uuidMap.get(uuid) : null;
      step = target?.step ?? null;
      label = target?.customOutputName || val.OutputName || target?.title || 'Action Output';
      break;
    }
    case 'Variable':
      kind = 'var';
      label = val.VariableName || 'Variable';
      break;
    default:
      if (val.OutputUUID) {
        kind = 'output';
        uuid = val.OutputUUID;
        const target = uuidMap.get(uuid);
        step = target?.step ?? null;
        label = target?.customOutputName || val.OutputName || target?.title || label;
      }
      break;
  }

  return { t: 'var', kind, label, uuid, step, aggs };
}

/**
 * Splits a WFTextTokenString using UTF-16 code unit offsets (matching NSRange).
 */
export function splitTokenString(tokenObj, uuidMap) {
  if (typeof tokenObj === 'string') {
    return tokenObj.length ? [{ t: 'text', v: tokenObj }] : [];
  }
  if (!tokenObj || typeof tokenObj !== 'object') {
    return tokenObj == null ? [] : [{ t: 'text', v: String(tokenObj) }];
  }
  if (tokenObj.WFSerializationType === 'WFTextTokenAttachment') {
    const v = resolveAttachment(tokenObj, uuidMap);
    return v ? [v] : [];
  }
  const inner = tokenObj.WFSerializationType === 'WFTextTokenString' && tokenObj.Value
    ? tokenObj.Value
    : tokenObj;
  if (typeof inner?.string !== 'string') {
    return [];
  }
  const str = inner.string;
  const attMap = inner.attachmentsByRange || {};
  const ranges = Object.entries(attMap)
    .map(([rangeKey, value]) => {
      const nums = rangeKey.match(/\d+/g);
      if (!nums || nums.length < 2) return null;
      return { start: Number(nums[0]), length: Number(nums[1]), value };
    })
    .filter(Boolean)
    .sort((a, b) => a.start - b.start);

  const tokens = [];
  let cursor = 0;
  for (const r of ranges) {
    if (r.start > cursor) {
      const txt = str.slice(cursor, r.start);
      if (txt) tokens.push({ t: 'text', v: txt });
    }
    const resolved = resolveAttachment(r.value, uuidMap);
    if (resolved) tokens.push(resolved);
    cursor = Math.max(cursor, r.start + r.length);
  }
  if (cursor < str.length) {
    const tail = str.slice(cursor);
    if (tail) tokens.push({ t: 'text', v: tail });
  }
  return tokens;
}

function tokensFromValue(val, uuidMap) {
  if (val === null || val === undefined) return [];
  if (typeof val === 'string') return val ? [{ t: 'text', v: val }] : [];
  if (typeof val === 'number' || typeof val === 'boolean') return [{ t: 'text', v: String(val) }];
  if (Array.isArray(val)) {
    const out = [];
    val.forEach((item, idx) => {
      if (idx > 0) out.push({ t: 'text', v: ', ' });
      out.push(...tokensFromValue(item, uuidMap));
    });
    return out;
  }
  if (typeof val === 'object') {
    if (val.WFSerializationType === 'WFTextTokenString') {
      return splitTokenString(val, uuidMap);
    }
    if (val.WFSerializationType === 'WFTextTokenAttachment') {
      const v = resolveAttachment(val, uuidMap);
      return v ? [v] : [];
    }
    if (val.WFSerializationType === 'WFQuantityFieldValue' && val.Value) {
      const mag = tokensFromValue(val.Value.Magnitude, uuidMap);
      const unit = val.Value.Unit ? ` ${val.Value.Unit}` : '';
      return [...mag, ...(unit ? [{ t: 'text', v: unit }] : [])];
    }
    if (
      val.WFSerializationType === 'WFNumberSubstitutableState' ||
      val.WFSerializationType === 'WFBooleanSubstitutableState' ||
      val.WFSerializationType === 'WFStringSubstitutableState' ||
      val.WFSerializationType === 'WFLinkEnumerationSubstitutableState' ||
      val.WFSerializationType === 'WFTokenAttachmentParameterState' ||
      val.WFSerializationType === 'WFTokenStringParameterState'
    ) {
      return tokensFromValue(val.Value, uuidMap);
    }
    if (val.Type && (val.Type === 'Variable' || val.Type === 'ActionOutput' || val.Type === 'ExtensionInput' || val.Type === 'Clipboard' || val.Type === 'CurrentDate' || val.Type === 'DeviceDetails' || val.Type === 'CurrentApp' || val.Type === 'Ask')) {
      const v = resolveAttachment(val, uuidMap);
      return v ? [v] : [];
    }
    return [{ t: 'text', v: JSON.stringify(sanitizeForJson(val)) }];
  }
  return [{ t: 'text', v: String(val) }];
}

function parseDictFieldValue(field, uuidMap) {
  const inner = field?.WFSerializationType === 'WFDictionaryFieldValue' ? field.Value : field;
  const items = inner?.WFDictionaryFieldValueItems;
  if (!Array.isArray(items)) return [];
  return items.map((item) => {
    const keyTokens = tokensFromValue(item.WFKey, uuidMap);
    const typeCode = item.WFItemType;
    let typeName = 'Text';
    let valueTokens = [];
    let nested = null;
    if (typeCode === 0) {
      typeName = 'Text';
      valueTokens = tokensFromValue(item.WFValue, uuidMap);
    } else if (typeCode === 1) {
      typeName = 'Dictionary';
      const sub = item.WFValue?.Value || item.WFValue;
      nested = parseDictFieldValue(sub, uuidMap);
    } else if (typeCode === 2) {
      typeName = 'Array';
      const arr = item.WFValue?.Value;
      if (Array.isArray(arr)) {
        nested = arr.map((el) => {
          if (typeof el === 'string') return { key: [], type: 'Text', tokens: [{ t: 'text', v: el }] };
          if (el && typeof el === 'object' && 'WFItemType' in el) {
            return {
              key: [],
              type: el.WFItemType === 3 ? 'Number' : el.WFItemType === 4 ? 'Boolean' : 'Item',
              tokens: tokensFromValue(el.WFValue, uuidMap),
            };
          }
          return { key: [], type: 'Item', tokens: tokensFromValue(el, uuidMap) };
        });
      }
    } else if (typeCode === 3) {
      typeName = 'Number';
      valueTokens = tokensFromValue(item.WFValue, uuidMap);
    } else if (typeCode === 4) {
      typeName = 'Boolean';
      valueTokens = tokensFromValue(item.WFValue, uuidMap);
    } else if (typeCode === 5) {
      typeName = 'File';
      valueTokens = tokensFromValue(item.WFValue, uuidMap);
    } else {
      typeName = `Type ${typeCode}`;
      valueTokens = tokensFromValue(item.WFValue, uuidMap);
    }
    return { key: keyTokens, type: typeName, tokens: valueTokens, nested };
  });
}

function formatConditionRow(row, uuidMap) {
  const opCode = row.WFCondition ?? row.Operator;
  const opLabel = CONDITION_LABELS[opCode] ?? `op(${opCode})`;

  // Left-hand side
  let left = [];
  if (row.WFInput) {
    left = tokensFromValue(row.WFInput, uuidMap);
  } else if (row.Property) {
    left = [{ t: 'text', v: row.Property }];
  }

  // Unary operators (has any value / does not have any value / is today)
  if (opCode === 100 || opCode === 101 || opCode === 1002) {
    return [...left, { t: 'op', v: opLabel }];
  }

  // Right-hand side
  let right = [];
  if ('WFConditionalActionString' in row) {
    right = tokensFromValue(row.WFConditionalActionString, uuidMap);
  } else if ('WFNumberValue' in row) {
    right = tokensFromValue(row.WFNumberValue, uuidMap);
  } else if ('WFBooleanValue' in row) {
    right = [{ t: 'text', v: row.WFBooleanValue ? 'True' : 'False' }];
  } else if ('WFEnumerationValue' in row) {
    right = tokensFromValue(row.WFEnumerationValue, uuidMap);
  } else if ('WFDuration' in row) {
    right = tokensFromValue(row.WFDuration, uuidMap);
  } else if (row.Values && typeof row.Values === 'object') {
    const vals = row.Values;
    if ('String' in vals) right = tokensFromValue(vals.String, uuidMap);
    else if ('Number' in vals && 'Unit' in vals && (opCode === 1000 || opCode === 1001)) {
      right = [...tokensFromValue(vals.Number, uuidMap), { t: 'text', v: ` ${CALENDAR_UNITS[vals.Unit] || ''}`.trimEnd() }];
    } else if ('Number' in vals) right = tokensFromValue(vals.Number, uuidMap);
    else if ('Bool' in vals) right = [{ t: 'text', v: vals.Bool ? 'True' : 'False' }];
    else if ('Enumeration' in vals) right = tokensFromValue(vals.Enumeration, uuidMap);
    else if ('Email' in vals) right = tokensFromValue(vals.Email, uuidMap);
    else if ('Phone' in vals) right = tokensFromValue(vals.Phone, uuidMap);
    else if ('Date' in vals && 'AnotherDate' in vals) {
      right = [...tokensFromValue(vals.Date, uuidMap), { t: 'op', v: 'and' }, ...tokensFromValue(vals.AnotherDate, uuidMap)];
    } else if ('Date' in vals) right = tokensFromValue(vals.Date, uuidMap);
    else if ('ContactHandle' in vals) right = tokensFromValue(vals.ContactHandle, uuidMap);
  }

  return [...left, { t: 'op', v: opLabel }, ...right];
}

function formatIfHeader(params, uuidMap) {
  if (params.WFConditions?.WFSerializationType === 'WFContentPredicateTableTemplate' && params.WFConditions.Value) {
    const tpl = params.WFConditions.Value;
    const prefix = tpl.WFActionParameterFilterPrefix === 0 ? 'any' : 'all';
    const rows = Array.isArray(tpl.WFActionParameterFilterTemplates)
      ? tpl.WFActionParameterFilterTemplates
      : [];
    const tokens = [];
    if (rows.length > 1) {
      tokens.push({ t: 'op', v: prefix === 'any' ? 'ANY:' : 'ALL:' });
    }
    rows.forEach((row, idx) => {
      if (idx > 0) tokens.push({ t: 'op', v: prefix === 'any' ? 'OR' : 'AND' });
      tokens.push(...formatConditionRow(row, uuidMap));
    });
    return tokens;
  }
  return formatConditionRow(params, uuidMap);
}

function buildActionSummary(shortId, params, uuidMap) {
  const details = [];
  let summary = [];
  let commentText = null;
  let badge = null;

  switch (shortId) {
    case 'comment':
      commentText = typeof params.WFCommentActionText === 'string'
        ? params.WFCommentActionText
        : '';
      break;

    case 'setvariable':
      summary = [
        { t: 'text', v: 'Set ' },
        { t: 'var', kind: 'var', label: params.WFVariableName || 'Variable', uuid: null, step: null, aggs: [] },
        { t: 'text', v: ' to ' },
        ...tokensFromValue(params.WFInput, uuidMap),
      ];
      break;

    case 'appendvariable':
      summary = [
        { t: 'text', v: 'Add ' },
        ...tokensFromValue(params.WFInput, uuidMap),
        { t: 'text', v: ' to ' },
        { t: 'var', kind: 'var', label: params.WFVariableName || 'Variable', uuid: null, step: null, aggs: [] },
      ];
      break;

    case 'getvariable':
      summary = [
        { t: 'var', kind: 'var', label: params.WFVariable?.Value?.VariableName || params.WFVariableName || 'Variable', uuid: null, step: null, aggs: [] },
      ];
      break;

    case 'gettext': {
      const tokens = tokensFromValue(params.WFTextActionText, uuidMap);
      const plain = tokens.map((t) => (t.t === 'text' ? t.v : '')).join('');
      if (plain.length > 90 || plain.includes('\n')) {
        const preview = plain.replace(/\s+/g, ' ').slice(0, 72) + (plain.length > 72 ? '…' : '');
        summary = [{ t: 'text', v: preview }];
        details.push({ kind: 'tokens', label: 'Text', tokens });
      } else {
        summary = tokens;
      }
      break;
    }

    case 'count':
      summary = [
        { t: 'text', v: params.WFCountType || 'Items' },
        ...(params.Input ? [{ t: 'text', v: ' in ' }, ...tokensFromValue(params.Input, uuidMap)] : []),
      ];
      break;

    case 'choosefromlist': {
      summary = tokensFromValue(params.WFInput, uuidMap);
      if (params.WFChooseFromListActionPrompt) {
        details.push({ kind: 'tokens', label: 'Prompt', tokens: tokensFromValue(params.WFChooseFromListActionPrompt, uuidMap) });
      }
      const flags = [];
      if (params.WFChooseFromListActionSelectMultiple) flags.push('Select Multiple');
      if (params.WFChooseFromListActionSelectAllInitially) flags.push('Select All Initially');
      if (flags.length) details.push({ kind: 'kv', label: 'Options', value: flags.join(' · ') });
      break;
    }

    case 'makezip':
      summary = [
        ...(params.WFArchiveFormat ? [{ t: 'text', v: `${params.WFArchiveFormat} from ` }] : [{ t: 'text', v: 'ZIP from ' }]),
        ...tokensFromValue(params.WFInput, uuidMap),
      ];
      if (params.WFZIPName) {
        details.push({ kind: 'tokens', label: 'Archive Name', tokens: tokensFromValue(params.WFZIPName, uuidMap) });
      }
      break;

    case 'getitemtype':
    case 'getitemname':
    case 'text.trimwhitespace':
    case 'setclipboard':
    case 'detect.text':
    case 'detect.link':
    case 'detect.number':
    case 'detect.dictionary':
    case 'detect.date':
    case 'openurl':
    case 'previewdocument':
    case 'share':
    case 'urlencode':
    case 'base64encode':
      summary = tokensFromValue(params.WFInput ?? params.WFURL, uuidMap);
      if (shortId === 'base64encode' && params.WFEncodeMode) {
        badge = params.WFEncodeMode;
      }
      break;

    case 'notification': {
      const body = tokensFromValue(params.WFNotificationActionBody, uuidMap);
      if (params.WFNotificationActionTitle) {
        summary = [...tokensFromValue(params.WFNotificationActionTitle, uuidMap), { t: 'op', v: '—' }, ...body];
      } else {
        summary = body;
      }
      if (params.WFNotificationActionSound === false) {
        details.push({ kind: 'kv', label: 'Sound', value: 'Off' });
      }
      break;
    }

    case 'alert':
      summary = tokensFromValue(params.WFAlertActionTitle || params.WFAlertActionMessage, uuidMap);
      if (params.WFAlertActionTitle && params.WFAlertActionMessage) {
        details.push({ kind: 'tokens', label: 'Message', tokens: tokensFromValue(params.WFAlertActionMessage, uuidMap) });
      }
      break;

    case 'showresult':
      summary = tokensFromValue(params.Text, uuidMap);
      break;

    case 'downloadurl': {
      const method = params.WFHTTPMethod || 'GET';
      badge = method;
      summary = tokensFromValue(params.WFURL, uuidMap);
      if (params.WFHTTPHeaders) {
        const rows = parseDictFieldValue(params.WFHTTPHeaders, uuidMap);
        if (rows.length) details.push({ kind: 'dict', label: 'Headers', rows });
      }
      if (params.WFHTTPBodyType) {
        details.push({ kind: 'kv', label: 'Body Type', value: params.WFHTTPBodyType });
      }
      if (params.WFFormValues) {
        const rows = parseDictFieldValue(params.WFFormValues, uuidMap);
        if (rows.length) details.push({ kind: 'dict', label: 'Form Body', rows });
      }
      if (params.WFJSONValues) {
        const rows = parseDictFieldValue(params.WFJSONValues, uuidMap);
        if (rows.length) details.push({ kind: 'dict', label: 'JSON Body', rows });
      }
      if (params.WFRequestVariable) {
        details.push({ kind: 'tokens', label: 'File/Body', tokens: tokensFromValue(params.WFRequestVariable, uuidMap) });
      }
      break;
    }

    case 'url':
      summary = tokensFromValue(params.WFURLActionURL, uuidMap);
      break;

    case 'dictionary': {
      const rows = parseDictFieldValue(params.WFItems, uuidMap);
      summary = [{ t: 'text', v: `${rows.length} ${rows.length === 1 ? 'item' : 'items'}` }];
      if (rows.length) details.push({ kind: 'dict', label: 'Entries', rows });
      break;
    }

    case 'getvalueforkey': {
      const getType = params.WFGetDictionaryValueType || 'Value';
      summary = [
        { t: 'text', v: `${getType} for ` },
        ...tokensFromValue(params.WFDictionaryKey, uuidMap),
        { t: 'text', v: ' in ' },
        ...tokensFromValue(params.WFInput, uuidMap),
      ];
      break;
    }

    case 'setvalueforkey':
      summary = [
        { t: 'text', v: 'Set ' },
        ...tokensFromValue(params.WFDictionaryKey, uuidMap),
        { t: 'text', v: ' to ' },
        ...tokensFromValue(params.WFDictionaryValue, uuidMap),
        { t: 'text', v: ' in ' },
        ...tokensFromValue(params.WFDictionary, uuidMap),
      ];
      break;

    case 'list': {
      const items = Array.isArray(params.WFItems) ? params.WFItems : [];
      summary = [{ t: 'text', v: `${items.length} ${items.length === 1 ? 'item' : 'items'}` }];
      items.forEach((it, idx) => {
        const val = it?.WFValue ?? it;
        details.push({ kind: 'tokens', label: `#${idx + 1}`, tokens: tokensFromValue(val, uuidMap) });
      });
      break;
    }

    case 'getitemfromlist':
      summary = [
        { t: 'text', v: `${params.WFItemSpecifier || 'First Item'} from ` },
        ...tokensFromValue(params.WFInput, uuidMap),
      ];
      break;

    case 'ask':
      summary = tokensFromValue(params.WFAskActionPrompt, uuidMap);
      if (params.WFInputType) badge = params.WFInputType;
      if (params.WFAskActionDefaultAnswer) {
        details.push({ kind: 'tokens', label: 'Default', tokens: tokensFromValue(params.WFAskActionDefaultAnswer, uuidMap) });
      }
      break;

    case 'runworkflow':
      summary = tokensFromValue(params.WFWorkflowName || params.WFWorkflow?.workflowName, uuidMap);
      if (params.WFInput) {
        details.push({ kind: 'tokens', label: 'Input', tokens: tokensFromValue(params.WFInput, uuidMap) });
      }
      break;

    case 'delay':
    case 'wait':
      summary = [...tokensFromValue(params.WFDelayTime, uuidMap), { t: 'text', v: ' seconds' }];
      break;

    case 'text.split':
      summary = [
        ...tokensFromValue(params.text, uuidMap),
        { t: 'op', v: 'by' },
        { t: 'text', v: params.WFTextSeparator || 'New Lines' },
      ];
      break;

    case 'text.combine':
      summary = [
        ...tokensFromValue(params.text, uuidMap),
        { t: 'op', v: 'with' },
        { t: 'text', v: params.WFTextSeparator || 'New Lines' },
      ];
      break;

    case 'text.replace':
      summary = [
        ...tokensFromValue(params.WFReplaceTextFind, uuidMap),
        { t: 'op', v: '→' },
        ...tokensFromValue(params.WFReplaceTextReplace, uuidMap),
      ];
      if (params.WFInput) details.push({ kind: 'tokens', label: 'In', tokens: tokensFromValue(params.WFInput, uuidMap) });
      if (params.WFReplaceTextRegularExpression) badge = 'Regex';
      break;

    case 'text.match':
      summary = tokensFromValue(params.WFMatchTextPattern, uuidMap);
      if (params.text) details.push({ kind: 'tokens', label: 'In', tokens: tokensFromValue(params.text, uuidMap) });
      break;

    case 'output':
      summary = tokensFromValue(params.WFOutput, uuidMap);
      break;

    case 'exit':
    case 'nothing':
      break;

    default: {
      // Generic fallback for unknown actions / App Intents
      const entries = Object.entries(params).filter(([k]) => !INTERNAL_PARAM_KEYS.has(k));
      if (entries.length === 1) {
        summary = tokensFromValue(entries[0][1], uuidMap);
      } else {
        for (const [k, v] of entries) {
          const niceKey = k.replace(/^WF/, '').replace(/([a-z])([A-Z])/g, '$1 $2');
          if (v?.WFSerializationType === 'WFDictionaryFieldValue') {
            const rows = parseDictFieldValue(v, uuidMap);
            details.push({ kind: 'dict', label: niceKey, rows });
          } else {
            details.push({ kind: 'tokens', label: niceKey, tokens: tokensFromValue(v, uuidMap) });
          }
        }
      }
      break;
    }
  }

  return { summary, details, commentText, badge };
}

function countTreeStats(nodes) {
  let actions = 0;
  let branches = 0;
  for (const n of nodes) {
    if (n.kind === 'action') {
      actions += 1;
    } else if (n.kind === 'block') {
      branches += 1;
      for (const br of n.branches) {
        const sub = countTreeStats(br.children);
        br.actionCount = sub.actions;
        br.nestedBranchCount = sub.branches;
        actions += sub.actions;
        branches += sub.branches;
      }
      n.actionCount = n.branches.reduce((a, b) => a + b.actionCount, 0);
      n.nestedBranchCount = n.branches.reduce((a, b) => a + b.nestedBranchCount, 0);
    }
  }
  return { actions, branches };
}

/**
 * Build a complete visualization AST from a parsed shortcut plist.
 */
export function buildShortcutAst(parsedResult, options = {}) {
  const wf = parsedResult.shortcut || parsedResult;
  const rawActions = Array.isArray(wf.WFWorkflowActions) ? wf.WFWorkflowActions : [];
  const importQuestions = Array.isArray(wf.WFWorkflowImportQuestions) ? wf.WFWorkflowImportQuestions : [];
  const importQByIndex = new Map();
  for (const q of importQuestions) {
    if (typeof q.ActionIndex === 'number') {
      importQByIndex.set(q.ActionIndex, q.Text || 'Import Question');
    }
  }

  // First pass: build UUID -> action metadata map for Magic Variable links
  const uuidMap = new Map();
  rawActions.forEach((act, idx) => {
    const p = act.WFWorkflowActionParameters || {};
    if (p.UUID) {
      const info = lookupAction(act.WFWorkflowActionIdentifier || '', p);
      uuidMap.set(p.UUID, {
        step: idx + 1,
        title: info.title,
        customOutputName: p.CustomOutputName || null,
      });
    }
  });

  // Second pass: build nested control-flow tree
  const root = [];
  const stack = [{ list: root, block: null }];
  const blockTypes = new Set([
    'is.workflow.actions.conditional',
    'is.workflow.actions.choosefrommenu',
    'is.workflow.actions.repeat.count',
    'is.workflow.actions.repeat.each',
  ]);

  rawActions.forEach((act, idx) => {
    const id = act.WFWorkflowActionIdentifier || 'unknown';
    const p = act.WFWorkflowActionParameters || {};
    const step = idx + 1;
    const mode = p.WFControlFlowMode;
    const groupId = p.GroupingIdentifier || null;
    const info = lookupAction(id, p);
    const importQuestion = importQByIndex.get(idx) || null;

    if (blockTypes.has(id) && (mode === 0 || mode === 1 || mode === 2)) {
      if (mode === 0) {
        let blockKind = 'if';
        let headerTokens = [];
        let title = info.title;
        let branchLabel = 'Then';
        if (id === 'is.workflow.actions.conditional') {
          blockKind = 'if';
          title = 'If';
          headerTokens = formatIfHeader(p, uuidMap);
          branchLabel = 'If';
        } else if (id === 'is.workflow.actions.choosefrommenu') {
          blockKind = 'menu';
          title = 'Menu';
          headerTokens = tokensFromValue(p.WFMenuPrompt || 'Choose from Menu', uuidMap);
          branchLabel = null;
        } else if (id === 'is.workflow.actions.repeat.count') {
          blockKind = 'repeat';
          title = 'Repeat';
          headerTokens = [...tokensFromValue(p.WFRepeatCount ?? 1, uuidMap), { t: 'text', v: ' times' }];
          branchLabel = 'Repeat';
        } else if (id === 'is.workflow.actions.repeat.each') {
          blockKind = 'repeat-each';
          title = 'Repeat with Each';
          headerTokens = tokensFromValue(p.WFInput, uuidMap);
          branchLabel = 'Each item';
        }

        const blockNode = {
          kind: 'block',
          blockKind,
          id,
          step,
          uuid: p.UUID || null,
          groupId,
          title,
          headerTokens,
          branches: [],
          actionCount: 0,
          nestedBranchCount: 0,
          endStep: null,
        };

        if (blockKind === 'menu') {
          // Menu options arrive as mode 1 nodes
          stack[stack.length - 1].list.push(blockNode);
          stack.push({ list: [], block: blockNode, branch: null });
        } else {
          const initialBranch = {
            kind: 'branch',
            label: branchLabel,
            step,
            isElse: false,
            children: [],
            actionCount: 0,
            nestedBranchCount: 0,
          };
          blockNode.branches.push(initialBranch);
          stack[stack.length - 1].list.push(blockNode);
          stack.push({ list: initialBranch.children, block: blockNode, branch: initialBranch });
        }
        return;
      }

      if (mode === 1) {
        // Find matching block on stack
        let top = stack[stack.length - 1];
        if (top.block && (!groupId || top.block.groupId === groupId)) {
          const blockNode = top.block;
          const isMenu = blockNode.blockKind === 'menu';
          const newBranch = {
            kind: 'branch',
            label: isMenu ? (p.WFMenuItemTitle || 'Option') : 'Otherwise',
            step,
            isElse: !isMenu,
            children: [],
            actionCount: 0,
            nestedBranchCount: 0,
          };
          blockNode.branches.push(newBranch);
          top.list = newBranch.children;
          top.branch = newBranch;
          return;
        }
      }

      if (mode === 2) {
        // Close matching block
        let matchIdx = -1;
        for (let s = stack.length - 1; s >= 1; s--) {
          if (stack[s].block && (!groupId || stack[s].block.groupId === groupId)) {
            matchIdx = s;
            break;
          }
        }
        if (matchIdx !== -1) {
          stack[matchIdx].block.endStep = step;
          stack.length = matchIdx;
          return;
        }
      }
    }

    const { summary, details, commentText, badge } = buildActionSummary(info.shortId, p, uuidMap);
    const node = {
      kind: 'action',
      step,
      id,
      shortId: info.shortId,
      title: info.title,
      category: info.category,
      icon: info.icon,
      appName: info.appName,
      uuid: p.UUID || null,
      customOutputName: p.CustomOutputName || null,
      importQuestion,
      badge,
      summary,
      details,
      commentText,
    };
    stack[stack.length - 1].list.push(node);
  });

  const stats = countTreeStats(root);
  const iconColor = resolveIconColor(wf.WFWorkflowIcon?.WFWorkflowIconStartColor);
  const workflowTypes = Array.isArray(wf.WFWorkflowTypes) ? wf.WFWorkflowTypes.map(friendlyWorkflowType) : [];
  const inputTypes = Array.isArray(wf.WFWorkflowInputContentItemClasses)
    ? wf.WFWorkflowInputContentItemClasses.map(friendlyContentItem)
    : [];

  return {
    meta: {
      name: options.name || wf.name || 'Untitled Shortcut',
      iconColor: iconColor.hex,
      iconColorName: iconColor.name,
      iconGlyph: wf.WFWorkflowIcon?.WFWorkflowIconGlyphNumber ?? null,
      clientVersion: wf.WFWorkflowClientVersion ?? null,
      workflowTypes,
      inputTypes,
      inputCount: inputTypes.length,
      importQuestionsCount: importQuestions.length,
      totalActions: rawActions.length,
      leafActions: stats.actions,
      totalBranches: stats.branches,
      format: parsedResult.format || 'unknown',
      signed: Boolean(parsedResult.signed),
      signingInfo: parsedResult.signingInfo || null,
      checksumVerified: Boolean(parsedResult.checksumVerified),
    },
    tree: root,
    raw: options.includeRaw === false ? null : sanitizeForJson(wf),
  };
}
