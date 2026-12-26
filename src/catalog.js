/**
 * Action catalog, category styles, condition labels, content item names,
 * and icon color palette for Apple Shortcuts.
 */

export const ICON_COLORS = {
  4282601983: { name: 'Red', hex: '#FF4351' },
  4251333119: { name: 'Dark Orange', hex: '#FD6631' },
  4271458815: { name: 'Orange', hex: '#FE9949' },
  4274264319: { name: 'Yellow', hex: '#FEC418' },
  4292093695: { name: 'Green', hex: '#4CD964' },
  431817727:  { name: 'Teal', hex: '#19BD03' },
  1440408063: { name: 'Light Blue', hex: '#55DAE1' },
  463140863:  { name: 'Blue', hex: '#1B9AF7' },
  946986751:  { name: 'Dark Blue', hex: '#3871DE' },
  2071128575: { name: 'Indigo', hex: '#5856D6' },
  3679049983: { name: 'Magenta', hex: '#D849B4' },
  3980825855: { name: 'Pink', hex: '#ED4694' },
  3031607807: { name: 'Taupe', hex: '#9E9B92' },
  2846468607: { name: 'Slate', hex: '#7A7A80' },
  255:        { name: 'Charcoal', hex: '#3A3A3C' },
};

export function resolveIconColor(rawColor) {
  if (rawColor === undefined || rawColor === null) {
    return { name: 'Blue', hex: '#1B9AF7' };
  }
  const u32 = (Number(rawColor) >>> 0);
  if (ICON_COLORS[u32]) return ICON_COLORS[u32];
  // Extract RRGGBBAA
  const r = (u32 >>> 24) & 0xff;
  const g = (u32 >>> 16) & 0xff;
  const b = (u32 >>> 8) & 0xff;
  const hex = `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`;
  return { name: 'Custom', hex };
}

export const CATEGORIES = {
  scripting: { label: 'Scripting', color: '#5A6475', bg: '#5A6475' },
  control:   { label: 'Control Flow', color: '#4B6584', bg: '#4B6584' },
  variable:  { label: 'Variables', color: '#E07A22', bg: '#E07A22' },
  web:       { label: 'Web', color: '#1F9D55', bg: '#1F9D55' },
  text:      { label: 'Text', color: '#C99700', bg: '#C99700' },
  data:      { label: 'Data', color: '#2B6CB0', bg: '#2B6CB0' },
  files:     { label: 'Files', color: '#2F7CF6', bg: '#2F7CF6' },
  media:     { label: 'Media', color: '#D9485F', bg: '#D9485F' },
  ui:        { label: 'Prompts & Alerts', color: '#D95D39', bg: '#D95D39' },
  sharing:   { label: 'Sharing', color: '#008B8B', bg: '#008B8B' },
  device:    { label: 'Device', color: '#4A5568', bg: '#4A5568' },
  comment:   { label: 'Comment', color: '#B78A28', bg: '#B78A28' },
  app:       { label: 'App Action', color: '#3871DE', bg: '#3871DE' },
};

export const CONDITION_LABELS = {
  0: 'is less than',
  1: 'is less than or equal to',
  2: 'is greater than',
  3: 'is greater than or equal to',
  4: 'is',
  5: 'is not',
  8: 'begins with',
  9: 'ends with',
  99: 'contains',
  100: 'has any value',
  101: 'does not have any value',
  999: 'does not contain',
  1000: 'is in the next',
  1001: 'is in the last',
  1002: 'is today',
  1003: 'is between',
};

export const CALENDAR_UNITS = {
  4: 'years',
  8: 'months',
  16: 'days',
  32: 'hours',
  64: 'minutes',
  128: 'seconds',
  8192: 'weeks',
};

export const WORKFLOW_TYPES = {
  ActionExtension: 'Share Sheet',
  Watch: 'Apple Watch',
  WatchKit: 'Apple Watch',
  NCWidget: 'Widget',
  MenuBar: 'Menu Bar',
  QuickActions: 'Quick Actions',
  Sleep: 'Sleep Mode',
  ReceivesOnScreenContent: 'On-Screen Content',
};

export const CONTENT_ITEM_NAMES = {
  WFAppContentItem: 'App',
  WFAppStoreAppContentItem: 'App Store App',
  WFArticleContentItem: 'Article',
  WFAVAssetContentItem: 'Media',
  WFBooleanContentItem: 'Boolean',
  WFCalendarEventContentItem: 'Calendar Event',
  WFContactContentItem: 'Contact',
  WFDateContentItem: 'Date',
  WFDCMapsLinkContentItem: 'Maps Link',
  WFDictionaryContentItem: 'Dictionary',
  WFEmailAddressContentItem: 'Email Address',
  WFFolderContentItem: 'Folder',
  WFGenericFileContentItem: 'File',
  WFImageContentItem: 'Image',
  WFiTunesProductContentItem: 'iTunes Product',
  WFLocationContentItem: 'Location',
  WFNumberContentItem: 'Number',
  WFPDFContentItem: 'PDF',
  WFPhoneNumberContentItem: 'Phone Number',
  WFPhotoMediaContentItem: 'Photo Media',
  WFReminderContentItem: 'Reminder',
  WFRichTextContentItem: 'Rich Text',
  WFSafariWebPageContentItem: 'Safari Web Page',
  WFStringContentItem: 'Text',
  WFURLContentItem: 'URL',
};

export function friendlyContentItem(cls) {
  if (!cls) return '';
  if (CONTENT_ITEM_NAMES[cls]) return CONTENT_ITEM_NAMES[cls];
  return String(cls)
    .replace(/^WF/, '')
    .replace(/ContentItem$/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim();
}

export function friendlyWorkflowType(t) {
  return WORKFLOW_TYPES[t] || String(t).replace(/([a-z])([A-Z])/g, '$1 $2');
}

// Inline SVG icon names mapped in viewer.js
// Keys are action identifiers without "is.workflow.actions." prefix (or full id)
export const ACTION_CATALOG = {
  // Control Flow
  'conditional':              { title: 'If', category: 'control', icon: 'branch' },
  'choosefrommenu':           { title: 'Choose from Menu', category: 'control', icon: 'menu' },
  'repeat.count':             { title: 'Repeat', category: 'control', icon: 'repeat' },
  'repeat.each':              { title: 'Repeat with Each', category: 'control', icon: 'repeat' },
  'exit':                     { title: 'Stop Shortcut', category: 'control', icon: 'stop' },
  'nothing':                  { title: 'Nothing', category: 'control', icon: 'circle-slash' },
  'delay':                    { title: 'Wait', category: 'control', icon: 'clock' },
  'wait':                     { title: 'Wait', category: 'control', icon: 'clock' },
  'waittoreturn':             { title: 'Wait to Return', category: 'control', icon: 'clock' },
  'runworkflow':              { title: 'Run Shortcut', category: 'control', icon: 'play' },
  'output':                   { title: 'Stop and Output', category: 'control', icon: 'corner-down-right' },
  'return':                   { title: 'Return', category: 'control', icon: 'corner-down-right' },

  // Comments
  'comment':                  { title: 'Comment', category: 'comment', icon: 'note' },

  // Variables
  'setvariable':              { title: 'Set Variable', category: 'variable', icon: 'variable' },
  'getvariable':              { title: 'Get Variable', category: 'variable', icon: 'variable' },
  'appendvariable':           { title: 'Add to Variable', category: 'variable', icon: 'plus-circle' },

  // Text
  'gettext':                  { title: 'Text', category: 'text', icon: 'text' },
  'text.trimwhitespace':      { title: 'Trim Whitespace', category: 'text', icon: 'scissors' },
  'text.split':               { title: 'Split Text', category: 'text', icon: 'scissors' },
  'text.combine':             { title: 'Combine Text', category: 'text', icon: 'text' },
  'text.replace':             { title: 'Replace Text', category: 'text', icon: 'search' },
  'text.match':               { title: 'Match Text', category: 'text', icon: 'search' },
  'text.match.getgroup':      { title: 'Get Group from Matched Text', category: 'text', icon: 'search' },
  'text.changecase':          { title: 'Change Case', category: 'text', icon: 'text' },
  'text.translate':           { title: 'Translate Text', category: 'text', icon: 'globe' },
  'detect.text':              { title: 'Get Text from Input', category: 'text', icon: 'text' },
  'detect.link':              { title: 'Get URLs from Input', category: 'text', icon: 'link' },
  'detect.number':            { title: 'Get Numbers from Input', category: 'text', icon: 'hash' },
  'detect.date':              { title: 'Get Dates from Input', category: 'text', icon: 'calendar' },
  'detect.dictionary':        { title: 'Get Dictionary from Input', category: 'data', icon: 'braces' },
  'detect.address':           { title: 'Get Addresses from Input', category: 'text', icon: 'map-pin' },
  'detect.emailaddress':      { title: 'Get Email Addresses from Input', category: 'text', icon: 'mail' },
  'detect.phonenumber':       { title: 'Get Phone Numbers from Input', category: 'text', icon: 'phone' },
  'base64encode':             { title: 'Base64 Encode', category: 'text', icon: 'code' },
  'urlencode':                { title: 'URL Encode', category: 'web', icon: 'link' },
  'hash':                     { title: 'Generate Hash', category: 'text', icon: 'hash' },

  // Data / Lists / Dictionaries / Numbers
  'count':                    { title: 'Count', category: 'data', icon: 'hash' },
  'getitemtype':              { title: 'Get Type', category: 'data', icon: 'tag' },
  'getitemname':              { title: 'Get Name', category: 'data', icon: 'tag' },
  'setitemname':              { title: 'Set Name', category: 'data', icon: 'tag' },
  'dictionary':               { title: 'Dictionary', category: 'data', icon: 'braces' },
  'getvalueforkey':           { title: 'Get Dictionary Value', category: 'data', icon: 'braces' },
  'setvalueforkey':           { title: 'Set Dictionary Value', category: 'data', icon: 'braces' },
  'list':                     { title: 'List', category: 'data', icon: 'list' },
  'getitemfromlist':          { title: 'Get Item from List', category: 'data', icon: 'list' },
  'filter.files':             { title: 'Filter Files', category: 'files', icon: 'filter' },
  'filter.photos':            { title: 'Find Photos', category: 'media', icon: 'filter' },
  'filter.calendarevents':    { title: 'Find Calendar Events', category: 'device', icon: 'calendar' },
  'filter.reminders':         { title: 'Find Reminders', category: 'device', icon: 'check' },
  'filter.contacts':          { title: 'Find Contacts', category: 'device', icon: 'user' },
  'filter.notes':             { title: 'Find Notes', category: 'device', icon: 'note' },
  'number':                   { title: 'Number', category: 'data', icon: 'hash' },
  'number.random':            { title: 'Random Number', category: 'data', icon: 'hash' },
  'math':                     { title: 'Calculate', category: 'data', icon: 'hash' },
  'calculateexpression':      { title: 'Calculate Expression', category: 'data', icon: 'hash' },
  'round':                    { title: 'Round Number', category: 'data', icon: 'hash' },
  'statistics':               { title: 'Calculate Statistics', category: 'data', icon: 'hash' },
  'format.number':            { title: 'Format Number', category: 'data', icon: 'hash' },
  'date':                     { title: 'Date', category: 'data', icon: 'calendar' },
  'format.date':              { title: 'Format Date', category: 'data', icon: 'calendar' },
  'adjustdate':               { title: 'Adjust Date', category: 'data', icon: 'calendar' },
  'gettimebetweendates':      { title: 'Get Time Between Dates', category: 'data', icon: 'calendar' },

  // Web & Network
  'url':                      { title: 'URL', category: 'web', icon: 'link' },
  'url.expand':               { title: 'Expand URL', category: 'web', icon: 'link' },
  'url.getheaders':           { title: 'Get Headers of URL', category: 'web', icon: 'globe' },
  'downloadurl':              { title: 'Get Contents of URL', category: 'web', icon: 'globe' },
  'openurl':                  { title: 'Open URLs', category: 'web', icon: 'external-link' },
  'getwebpagecontents':       { title: 'Get Contents of Web Page', category: 'web', icon: 'globe' },
  'runjavascriptonwebpage':    { title: 'Run JavaScript on Web Page', category: 'web', icon: 'code' },
  'gethtmlfromrichtext':      { title: 'Make HTML from Rich Text', category: 'web', icon: 'code' },
  'getmarkdownfromrichtext':  { title: 'Make Markdown from Rich Text', category: 'text', icon: 'text' },
  'getrichtextfromhtml':      { title: 'Make Rich Text from HTML', category: 'text', icon: 'text' },
  'getrichtextfrommarkdown':  { title: 'Make Rich Text from Markdown', category: 'text', icon: 'text' },
  'rss':                      { title: 'Get Items from RSS Feed', category: 'web', icon: 'globe' },

  // Files & Archives
  'makezip':                  { title: 'Make Archive', category: 'files', icon: 'archive' },
  'unzip':                    { title: 'Extract Archive', category: 'files', icon: 'archive' },
  'file':                     { title: 'File', category: 'files', icon: 'file' },
  'documentpicker.open':      { title: 'Get File', category: 'files', icon: 'file' },
  'documentpicker.save':      { title: 'Save File', category: 'files', icon: 'file' },
  'file.delete':              { title: 'Delete Files', category: 'files', icon: 'file' },
  'file.getfoldercontents':   { title: 'Get Contents of Folder', category: 'files', icon: 'folder' },
  'file.getlink':             { title: 'Get Link to File', category: 'files', icon: 'link' },
  'file.rename':              { title: 'Rename File', category: 'files', icon: 'file' },
  'file.move':                { title: 'Move File', category: 'files', icon: 'folder' },
  'file.createfolder':        { title: 'Create Folder', category: 'files', icon: 'folder' },
  'file.append':              { title: 'Append to Text File', category: 'files', icon: 'file' },
  'file.getdetails':          { title: 'Get Details of Files', category: 'files', icon: 'file' },
  'makepdf':                  { title: 'Make PDF', category: 'files', icon: 'file' },
  'extracttextfromimage':     { title: 'Extract Text from Image', category: 'media', icon: 'image' },

  // Prompts, Alerts, UI
  'choosefromlist':           { title: 'Choose from List', category: 'ui', icon: 'list-check' },
  'ask':                      { title: 'Ask for Input', category: 'ui', icon: 'prompt' },
  'alert':                    { title: 'Show Alert', category: 'ui', icon: 'bell' },
  'notification':             { title: 'Show Notification', category: 'ui', icon: 'bell' },
  'showresult':               { title: 'Show Result', category: 'ui', icon: 'eye' },
  'previewdocument':          { title: 'Quick Look', category: 'ui', icon: 'eye' },
  'showwebpage':              { title: 'Show Web Page', category: 'web', icon: 'globe' },

  // Sharing & Clipboard
  'setclipboard':             { title: 'Copy to Clipboard', category: 'sharing', icon: 'clipboard' },
  'getclipboard':             { title: 'Get Clipboard', category: 'sharing', icon: 'clipboard' },
  'share':                    { title: 'Share', category: 'sharing', icon: 'share' },
  'airdropdocument':          { title: 'AirDrop', category: 'sharing', icon: 'share' },
  'sendemail':                { title: 'Send Email', category: 'sharing', icon: 'mail' },
  'sendmessage':              { title: 'Send Message', category: 'sharing', icon: 'mail' },

  // Media
  'image.convert':            { title: 'Convert Image', category: 'media', icon: 'image' },
  'image.resize':             { title: 'Resize Image', category: 'media', icon: 'image' },
  'image.crop':               { title: 'Crop Image', category: 'media', icon: 'image' },
  'image.combine':            { title: 'Combine Images', category: 'media', icon: 'image' },
  'image.mask':               { title: 'Mask Image', category: 'media', icon: 'image' },
  'getlastphoto':             { title: 'Get Latest Photos', category: 'media', icon: 'image' },
  'selectphoto':              { title: 'Select Photos', category: 'media', icon: 'image' },
  'takescreenshot':           { title: 'Take Screenshot', category: 'media', icon: 'image' },
  'savetocameraroll':         { title: 'Save to Photo Album', category: 'media', icon: 'image' },
  'generatebarcode':          { title: 'Generate QR Code', category: 'media', icon: 'image' },
  'scanbarcode':              { title: 'Scan QR or Barcode', category: 'media', icon: 'image' },
  'speaktext':                { title: 'Speak Text', category: 'media', icon: 'volume' },
  'playmusic':                { title: 'Play Music', category: 'media', icon: 'volume' },
  'encodemedia':              { title: 'Encode Media', category: 'media', icon: 'image' },

  // Device / System
  'openapp':                  { title: 'Open App', category: 'device', icon: 'app' },
  'getdevicedetails':         { title: 'Get Device Details', category: 'device', icon: 'device' },
  'getbattery':               { title: 'Get Battery Status', category: 'device', icon: 'device' },
  'getcurrentlocation':       { title: 'Get Current Location', category: 'device', icon: 'map-pin' },
  'getcurrentapp':            { title: 'Get Current App', category: 'device', icon: 'app' },
  'runsshscript':             { title: 'Run Script Over SSH', category: 'scripting', icon: 'terminal' },
  'runshellscript':           { title: 'Run Shell Script', category: 'scripting', icon: 'terminal' },
  'getmyworkflows':           { title: 'Get My Shortcuts', category: 'scripting', icon: 'layers' },
  'vibrate':                  { title: 'Vibrate Device', category: 'device', icon: 'device' },
  'dnd.set':                  { title: 'Set Focus', category: 'device', icon: 'device' },
  'wifi.set':                 { title: 'Set Wi-Fi', category: 'device', icon: 'device' },
  'bluetooth.set':            { title: 'Set Bluetooth', category: 'device', icon: 'device' },
  'setbrightness':            { title: 'Set Brightness', category: 'device', icon: 'device' },
  'setvolume':                { title: 'Set Volume', category: 'device', icon: 'volume' },
  'getipaddress':             { title: 'Get Current IP Address', category: 'web', icon: 'globe' },
  'getwifi':                  { title: 'Get Network Details', category: 'device', icon: 'device' },
  'avairy.encode':            { title: 'Encode Media', category: 'media', icon: 'image' },
};

export function lookupAction(identifier, params = {}) {
  const shortId = identifier.startsWith('is.workflow.actions.')
    ? identifier.slice('is.workflow.actions.'.length)
    : identifier;
  if (ACTION_CATALOG[shortId]) {
    return { ...ACTION_CATALOG[shortId], shortId, appName: null };
  }
  const desc = params?.AppIntentDescriptor || params?.IntentAppDefinition;
  const appName = desc?.Name || null;
  const rawName = (desc?.AppIntentIdentifier || shortId.split('.').pop() || identifier)
    .replace(/AppIntent$/, '')
    .replace(/Intent$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/^\w/, (c) => c.toUpperCase())
    .trim();
  return {
    title: rawName || identifier,
    category: appName ? 'app' : 'scripting',
    icon: appName ? 'app' : 'layers',
    shortId,
    appName,
  };
}
