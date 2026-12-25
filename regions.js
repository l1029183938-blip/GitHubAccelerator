// Resolve both cached and newly imported subscriptions from the displayed name.
// Private routes never inherit a previous IP lookup or a free route's country.
const subscriptionRegion = (() => {
  const regions = [
    ['HK', /香港|港区|Hong\s*Kong/i], ['TW', /台[湾灣北中]|臺[灣北中]|Taiwan|Taipei/i],
    ['JP', /日本|东京|東京|大阪|Japan|Tokyo|Osaka/i], ['SG', /新加坡|狮城|獅城|Singapore/i],
    ['KR', /韩[国國]|韓國|首尔|首爾|Korea|Seoul/i], ['US', /美[国國]|美西|美东|洛杉矶|洛杉磯|西雅图|旧金山|纽约|United States|Los Angeles|Seattle|San Francisco|New York|\bUSA\b/i],
    ['FR', /法[国國]|巴黎|France|Paris/i], ['GB', /英[国國]|伦敦|倫敦|United Kingdom|London|(?:^|[^a-z])UK(?![a-z])/i],
    ['TH', /泰[国國]|曼谷|Thailand|Bangkok/i], ['DE', /德[国國]|法兰克福|Germany|Frankfurt/i],
    ['CA', /加拿大|温哥华|多伦多|Canada|Vancouver|Toronto/i], ['AU', /澳大利亚|澳洲|悉尼|Australia|Sydney/i],
    ['NL', /荷兰|荷蘭|Netherlands|Amsterdam/i], ['ID', /印度尼西亚|印尼|Indonesia/i],
    ['IN', /印度(?!尼西亚)|\bIndia\b/i], ['VN', /越南|Vietnam/i], ['RU', /俄罗斯|俄羅斯|Russia/i],
    ['MY', /马来西亚|馬來西亞|吉隆坡|Malaysia/i], ['PH', /菲律宾|菲律賓|Philippines/i],
    ['MO', /澳门|澳門|Maca[ou]/i], ['BR', /巴西|Brazil/i], ['TR', /土耳其|Turkey/i],
    ['CH', /瑞士|Switzerland/i], ['SE', /瑞典|Sweden/i], ['IT', /意大利|義大利|Italy/i],
    ['ES', /西班牙|Spain/i], ['ZA', /南非|South Africa/i], ['AE', /阿联酋|迪拜|Dubai/i]
  ];
  const codePattern = new RegExp('(?:^|[^A-Za-z])(' + regions.map(([key])=>key).join('|') + ')(?![A-Za-z])','i');
  return name => {
    const text = String(name || '').normalize('NFKC');
    const flag = text.match(/[🇦-🇿]{2}/u);
    if (flag) return Array.from(flag[0], x=>String.fromCharCode(65+x.codePointAt(0)-0x1F1E6)).join('');
    const match = regions.find(([,pattern])=>pattern.test(text));
    return match?.[0] || text.match(codePattern)?.[1].toUpperCase() || 'ZZ';
  };
})();

function routeRegion(view,row) {
  if (row.id.startsWith('u')) return subscriptionRegion(row.name);
  const measured = view.nodes[row.id]?.region;
  if (measured && measured !== 'ZZ') return measured;
  if (row.id==='1' || row.id==='2') return 'FR';
  return row.verified && /^[A-Z]{2}$/.test(row.region) ? row.region : 'ZZ';
}
