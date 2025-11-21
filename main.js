/**
 * 💡 設定情報 (変更なし)
 */
const properties = PropertiesService.getScriptProperties();
const NOTION_SECRET = properties.getProperty('NOTION_SECRET');
const NOTION_DATABASE_ID = properties.getProperty('NOTION_DATABASE_ID');


// ------------------------------------------------------------------------
// ヘルパー関数
// ------------------------------------------------------------------------

/**
 * 💡 ヘルパー関数: 今日を含めて過去5日間の検索開始日 (4日前の日付) を取得します。
 * @return {string} 検索開始日の日付文字列
 */
function getFiveDaysAgoStart() {
  const date = new Date();
  date.setDate(date.getDate() - 4); // 今日を含めて5日間 (4日前)
  
  const yyyy = date.getFullYear();
  const mm = (date.getMonth() + 1).toString().padStart(2, '0');
  const dd = date.getDate().toString().padStart(2, '0');
  
  return `${yyyy}/${mm}/${dd}`;
}


// ------------------------------------------------------------------------
// 1. Gmailからメールを取得し、情報を抽出（検索ロジックは維持）
// ------------------------------------------------------------------------

/**
 * 1. Gmailからその日（今日を含めた5日間）のメールを取得し、情報を抽出します。
 * @return {Array<object>} 抽出された情報オブジェクトのリスト
 */
function getAndExtractPaymentInfo() {
  const searchStartDate = getFiveDaysAgoStart(); 
  
  const GMAIL_SEARCH_QUERIES = [
    'after:' + searchStartDate + ' from:payinfo@121.ana.co.jp subject:"[ANA Pay]ご利用のお知らせ"',
    'after:' + searchStartDate + ' from:no-reply@pay.rakuten.co.jp subject:"楽天ペイアプリご利用内容確認メール"',
    'after:' + searchStartDate + ' from:statement@vpass.ne.jp subject:"ご利用のお知らせ【三井住友カード】"'
  ]; 

  Logger.log(`📧 Gmailを検索します。期間: ${searchStartDate} 以降（本日を含め5日間）。クエリを分割して実行します。`);

  let allThreads = [];
  
  GMAIL_SEARCH_QUERIES.forEach(query => {
    const threads = GmailApp.search(query);
    allThreads.push(...threads);
  });
  
  if (allThreads.length === 0) {
    Logger.log('✉️ 対象期間内に支払い通知メールは見つかりませんでした。');
    return [];
  }

  const allPaymentInfo = [];
  const processedMessages = [];
  const processedMessageIds = new Set(); 

  for (let i = 0; i < allThreads.length; i++) {
    const messages = allThreads[i].getMessages();
    for (let j = 0; j < messages.length; j++) {
      const message = messages[j];
      
      if (processedMessageIds.has(message.getId())) {
        continue;
      }
      processedMessageIds.add(message.getId());

      const body = message.getPlainBody();
      
      const extractedInfo = extractPaymentInfo(body);

      if (extractedInfo) {
        // 受信時刻の取得と追加
        const date = message.getDate();
        const hours = date.getHours().toString().padStart(2, '0');
        const minutes = date.getMinutes().toString().padStart(2, '0');
        extractedInfo.time = `${hours}:${minutes}`; // HH:MM 形式

        allPaymentInfo.push(extractedInfo);
        processedMessages.push(message); 
      }
    }
  }

  Logger.log(`✅ ${allPaymentInfo.length} 件の支払い情報をメールから抽出しました。`);
  
  if (processedMessages.length > 0) {
    // GmailApp.markMessagesRead(processedMessages); // 本番運用時にコメントアウトを解除
    Logger.log(`${processedMessages.length} 件のメールを既読にしました。`);
  }
  
  return allPaymentInfo;
}

/**
 * 2. メール本文から日付、金額、店舗名を正規表現で抽出し、特定の単語を除外します。
 * @param {string} body - メール本文
 * @return {object|null} 抽出された情報オブジェクト
 */
function extractPaymentInfo(body) {
  // 除外キーワードリスト
  const EXCLUSION_KEYWORDS = ['pasmo', 'edycharge', 'amazon', 'google play contents', 'ベルク']; 
  
  // 除外単語チェック (大文字・小文字を無視)
  const lowerBody = body.toLowerCase();
  for (let i = 0; i < EXCLUSION_KEYWORDS.length; i++) {
    const keyword = EXCLUSION_KEYWORDS[i];
    if (lowerBody.includes(keyword)) {
        Logger.log(`🚫 除外キーワード「${keyword}」が含まれるメールのため除外します。`);
        return null;
    }
  }

  let dateToReturn, amountToReturn, storeToReturn;
  let rawAmount;

  // 1. 楽天ペイの特殊な形式に対応
  if (body.includes('楽天ペイをご利用いただきありがとうございます。')) {
    // 最終修正: 日付と時刻の間に改行や曜日など、何がきてもマッチするように (?:[\s\S]*?) を使用
    const rakutenDatePattern = /ご利用日時\s*(\d{4}\/\d{2}\/\d{2})(?:[\s\S]*?)(\d{2}:\d{2})/;
    
    // 店舗名の正規表現 (前回の修正を維持: 改行に強い [\s\S]*? を使用)
    const rakutenStorePattern = /ご利用店舗\s*([\s\S]*?)\s*電話番号/; 
    
    // 金額の正規表現 (維持)
    const rakutenAmountPattern = /決済総額[\s¥]*([0-9,]+)/; 

    const dateMatch = body.match(rakutenDatePattern);
    const storeMatch = body.match(rakutenStorePattern);
    const amountMatch = body.match(rakutenAmountPattern);

    if (!dateMatch || !storeMatch || !amountMatch) {
        Logger.log("⚠️ 楽天ペイのメールですが、抽出に失敗しました。抽出失敗メールをスキップします。");
        return null; 
    }

    // 抽出
    dateToReturn = dateMatch[1].replace(/\//g, '-'); // YYYY/MM/DD -> YYYY-MM-DD に変換
    storeToReturn = storeMatch[1].trim(); 
    rawAmount = amountMatch[1];
    
  // 2. 三井住友カードの特殊な形式に対応
  } else if (body.includes('ご利用内容\nご利用日時：')) {
    // 三井住友カードの形式: ご利用日時：YYYY/MM/DD HH:MM[店舗名][（買物）][金額]円
    const smbcPattern = /ご利用日時：(\d{4}\/\d{2}\/\d{2})\s(\d{2}:\d{2})([^0-9]+)([0-9,]+)円/;
    const smbcMatch = body.match(smbcPattern);
    
    if (!smbcMatch) {
      Logger.log("⚠️ 三井住友カードのメールですが、抽出に失敗しました。");
      return null;
    }
    
    // 抽出
    dateToReturn = smbcMatch[1].replace(/\//g, '-'); // YYYY/MM/DD -> YYYY-MM-DD に変換
    storeToReturn = smbcMatch[3].trim();
    rawAmount = smbcMatch[4];

  // 3. 従来の形式 (ANA Payなど) に対応
  } else {
    // 従来の形式: ご利用日時：YYYY-MM-DD HH:MM:SS
    const datePattern = /ご利用日時：\s*(\d{4}-\d{2}-\d{2})\s*\d{2}:\d{2}:\d{2}/; 
    const amountPattern = /ご利用金額：\s*([\d,]+)円/;
    const storePattern = /ご利用店舗：\s*([^\s\n]+)/;

    const dateMatch = body.match(datePattern);
    const amountMatch = body.match(amountPattern);
    const storeMatch = body.match(storePattern);

    if (!dateMatch || !amountMatch || !storeMatch) {
      return null;
    }
    
    dateToReturn = dateMatch[1];
    rawAmount = amountMatch[1];
    storeToReturn = storeMatch[1];
  }
  
  // 抽出された店舗名に対して除外チェック
  const lowerStoreName = storeToReturn.toLowerCase();
  for (let i = 0; i < EXCLUSION_KEYWORDS.length; i++) {
    const keyword = EXCLUSION_KEYWORDS[i];
    if (lowerStoreName.includes(keyword)) {
        Logger.log(`🚫 店舗名「${storeToReturn}」に除外キーワード「${keyword}」が含まれるため除外します。`);
        return null;
    }
  }

  return {
    date: dateToReturn, 
    amount: parseInt(rawAmount.replace(/,/g, ''), 10), 
    store: storeToReturn,
  };
}

// ------------------------------------------------------------------------
// 3. Notionの表に出力（新規ページ追加）
// ------------------------------------------------------------------------

/**
 * 3. Notionの表に出力します。 (プロパティ名：店舗(Title), 金額(Number), 日付(Date), 時刻(Text), 計算対象外(Checkbox))
 * @param {object} info - 抽出された情報
 */
function createNotionPage(info) {
  if (!NOTION_SECRET || !NOTION_DATABASE_ID) {
    Logger.log('❌ エラー: スクリプトプロパティが設定されていません。');
    return;
  }

  Logger.log(`📝 Notionに追加中: ${info.date} ${info.time} / ${info.store} / ${info.amount}円`);
  
  const payload = {
    "parent": { "database_id": NOTION_DATABASE_ID },
    "properties": {
      "店舗": { "title": [{ "text": { "content": info.store } }] },
      "金額": { "number": info.amount },
      "日付": { "date": { "start": info.date } },
      "時刻": { "rich_text": [{ "text": { "content": info.time } }] }, 
    }
  };

  const options = {
    'method': 'post',
    'headers': {
      'Authorization': 'Bearer ' + NOTION_SECRET,
      'Content-Type': 'application/json',
      'Notion-Version': '2022-06-28'
    },
    'payload': JSON.stringify(payload),
    'muteHttpExceptions': true
  };

  const response = UrlFetchApp.fetch('https://api.notion.com/v1/pages', options);
  const responseCode = response.getResponseCode();

  if (responseCode !== 200) {
    Logger.log(`❌ Notion APIエラー (${responseCode}): ${response.getContentText()}`);
  }
}

// ------------------------------------------------------------------------
// 4. Notionデータベースのリセット（全ページ削除）
// ------------------------------------------------------------------------

/**
 * 4. Notionデータベース内の全ページを削除（アーカイブ）します。
 * (main関数内で呼び出されます)
 */
function resetNotionDatabase() {
  if (!NOTION_SECRET || !NOTION_DATABASE_ID) {
    Logger.log('❌ エラー: スクリプトプロパティが設定されていません。');
    return;
  }

  Logger.log('🗑️ Notionデータベースのリセットを開始します...');

  const queryUrl = `https://api.notion.com/v1/databases/${NOTION_DATABASE_ID}/query`;
  const headers = {
    'Authorization': 'Bearer ' + NOTION_SECRET,
    'Content-Type': 'application/json',
    'Notion-Version': '2022-06-28'
  };

  // 1. 全ページIDを取得
  let pageIds = [];
  let hasMore = true;
  let nextCursor = null;

  while (hasMore) {
    const queryPayload = nextCursor ? JSON.stringify({ start_cursor: nextCursor }) : JSON.stringify({});
    const queryOptions = {
      'method': 'post',
      'headers': headers,
      'payload': queryPayload,
      'muteHttpExceptions': true
    };

    const queryResponse = UrlFetchApp.fetch(queryUrl, queryOptions);
    const queryResult = JSON.parse(queryResponse.getContentText());

    if (queryResponse.getResponseCode() !== 200) {
      Logger.log(`❌ ページ取得エラー: ${queryResponse.getContentText()}`);
      return;
    }

    queryResult.results.forEach(page => pageIds.push(page.id));
    hasMore = queryResult.has_more;
    nextCursor = queryResult.next_cursor;
  }

  Logger.log(`📄 取得したページ数: ${pageIds.length} 件`);
  
  if (pageIds.length === 0) {
    Logger.log('✅ データベースはすでに空です。リセット処理を終了します。');
    return;
  }

  // 2. ページをアーカイブ（削除）
  let successCount = 0;
  for (let i = 0; i < pageIds.length; i++) {
    const pageId = pageIds[i];
    const archiveUrl = `https://api.notion.com/v1/pages/${pageId}`;
    
    const archivePayload = JSON.stringify({ archived: true });
    const archiveOptions = {
      'method': 'patch', 
      'headers': headers,
      'payload': archivePayload,
      'muteHttpExceptions': true
    };
    
    const archiveResponse = UrlFetchApp.fetch(archiveUrl, archiveOptions);
    
    if (archiveResponse.getResponseCode() === 200) {
      successCount++;
    }
  }

  Logger.log(`🎉 データベースのリセットが完了しました。${successCount} 件のページを削除しました。`);
}


// ------------------------------------------------------------------------
// ⚡️ メイン実行関数
// ------------------------------------------------------------------------

/**
 * ⚡️ メイン実行関数
 * 実行されるたびにリセットし、その日の最新の支払い情報を追加します。
 */
function main() {
  // 最初にデータベースをリセット
  resetNotionDatabase(); 
  
  const paymentInfoList = getAndExtractPaymentInfo();

  if (paymentInfoList.length > 0) {
    for (let i = 0; i < paymentInfoList.length; i++) {
      createNotionPage(paymentInfoList[i]);
    }
    Logger.log(`🎉 合計 ${paymentInfoList.length} 件の新しいデータをNotionに追加しました。`);
  } else {
      Logger.log("該当する支払い情報がありませんでした。");
  }
}