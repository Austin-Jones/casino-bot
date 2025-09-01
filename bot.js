/**
 * CasinoBot – Visual Slots & Advanced Roulette (European/American) with Progressive Jackpot
 * Host: "Velvet" (stylized persona)
 *
 * New in this version (per request):
 * - Roulette "real gambling" bets incl. Straight (number) 35:1, Red/Black 1:1, Even/Odd 1:1, Dozens 2:1
 * - Progressive JACKPOT funded by a rake on every bet (configurable). Default trigger on 0.
 * - Easily tweakable odds via CONFIG (wheel type, virtual zeros, bias map, payout multipliers)
 * - Clean, visual UI with buttons & a number select for straight bets
 *
 * Quick Start
 * 1) npm init -y
 * 2) npm i discord.js better-sqlite3 dotenv
 * 3) Create .env with:
 *      DISCORD_TOKEN=YOUR_BOT_TOKEN
 *      DISCORD_CLIENT_ID=YOUR_APP_CLIENT_ID
 *      DISCORD_GUILD_ID=YOUR_DEV_SERVER_GUILD_ID   # optional (faster command registration)
 * 4) node bot.js
 */

import {
  Client,
  GatewayIntentBits,
  Partials,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  REST,
  Routes,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  ComponentType,
} from "discord.js";
import Database from "better-sqlite3";
import dotenv from "dotenv";
import config from './config.js';

dotenv.config();
const CONFIG = config;

// ENV
const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.DISCORD_CLIENT_ID;
const GUILD_ID = process.env.DISCORD_GUILD_ID; // optional
if (!TOKEN || !CLIENT_ID) { console.error('Missing DISCORD_TOKEN or DISCORD_CLIENT_ID'); process.exit(1); }

// ========================
// DB Setup
// ========================
const db = new Database('casino.sqlite');
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  user_id TEXT PRIMARY KEY,
  balance INTEGER NOT NULL DEFAULT 0,
  last_daily TEXT
);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT
);
`);

function metaGet(key, fallback) {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  if (!row) return fallback;
  try { return JSON.parse(row.value); } catch { return row.value; }
}
function metaSet(key, val) {
  const str = typeof val === 'string' ? val : JSON.stringify(val);
  db.prepare('INSERT INTO meta (key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, str);
}

// Initialize jackpot if missing
if (CONFIG.ROULETTE.jackpot.enabled) {
  const existing = metaGet('jackpot_amount', null);
  if (existing == null) metaSet('jackpot_amount', CONFIG.ROULETTE.jackpot.seed);
}

const getUser = db.prepare('SELECT user_id, balance, last_daily FROM users WHERE user_id = ?');
const upsertUser = db.prepare('INSERT INTO users (user_id, balance, last_daily) VALUES (@user_id, @balance, @last_daily) ON CONFLICT(user_id) DO UPDATE SET balance=excluded.balance, last_daily=excluded.last_daily');

function todayStrUTC(){ return new Date().toISOString().slice(0,10); }
function ensureDaily(userId){
  const row = getUser.get(userId);
  const today = todayStrUTC();
  if (!row) { upsertUser.run({ user_id:userId, balance:CONFIG.DAILY_CREDITS, last_daily:today }); return { balance: CONFIG.DAILY_CREDITS, granted: CONFIG.DAILY_CREDITS }; }
  if (row.last_daily !== today) { const balance = row.balance + CONFIG.DAILY_CREDITS; upsertUser.run({ user_id:userId, balance, last_daily:today }); return { balance, granted: CONFIG.DAILY_CREDITS }; }
  return { balance: row.balance, granted: 0 };
}
function adjustBalance(userId, delta){
  const row = getUser.get(userId) || { user_id:userId, balance:0, last_daily:null };
  row.balance += delta; upsertUser.run(row); return row.balance;
}

function jackpotAmount(){ return metaGet('jackpot_amount', CONFIG.ROULETTE.jackpot.seed); }
function jackpotAdd(amount){ const next = Math.max(0, Math.floor(jackpotAmount() + amount)); metaSet('jackpot_amount', next); return next; }
function jackpotReset(){ metaSet('jackpot_amount', CONFIG.ROULETTE.jackpot.seed); return CONFIG.ROULETTE.jackpot.seed; }

// --- keep-alive HTTP server (for Replit/Glitch free hosting) ---
import http from "http";

const PORT = process.env.PORT || 3000;

const server = http.createServer((req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("ok");
});

server.listen(PORT, () => {
  console.log("Keep-alive server listening on port", PORT);
});
// ========================
// Discord Client & Commands
// ========================
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent], partials: [Partials.Channel] });

async function registerCommands(){
  const commands = [
    new SlashCommandBuilder().setName('casino').setDescription('Post the casino lobby in this channel.'),
    new SlashCommandBuilder().setName('balance').setDescription('Check your chip balance.'),
    new SlashCommandBuilder().setName('daily').setDescription(`Claim your daily ${CONFIG.DAILY_CREDITS} credits.`),
  ].map(c=>c.toJSON());
  const rest = new REST({ version: '10' }).setToken(TOKEN);
  if (GUILD_ID) await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), { body: commands });
  else await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands });
}

// ========================
// Visual Helpers & UI
// ========================
const SLOT_SYMBOLS = CONFIG.SLOTS.symbols;
const HOST_NAME = CONFIG.HOST_NAME; const HOST_COLOR = CONFIG.HOST_COLOR; const MIN_BET = CONFIG.MIN_BET; const DAILY_CREDITS = CONFIG.DAILY_CREDITS;

function randomChoice(arr){ return arr[Math.floor(Math.random()*arr.length)]; }
function sleep(ms){ return new Promise(r=>setTimeout(r,ms)); }
function hostEmbed(title, description){
  return new EmbedBuilder().setColor(HOST_COLOR).setAuthor({ name: `${HOST_NAME} • Casino Host` }).setTitle(title).setDescription(description).setFooter({ text: 'Play responsibly • Fake currency • For fun only' });
}
function lobbyComponents(){
  return [ new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('casino_slots').setStyle(ButtonStyle.Success).setEmoji('🎰').setLabel('Slots'),
    new ButtonBuilder().setCustomId('casino_roulette').setStyle(ButtonStyle.Primary).setEmoji('🎡').setLabel('Roulette'),
    new ButtonBuilder().setCustomId('casino_balance').setStyle(ButtonStyle.Secondary).setEmoji('💳').setLabel('Balance'),
    new ButtonBuilder().setCustomId('casino_daily').setStyle(ButtonStyle.Secondary).setEmoji('🎁').setLabel('Daily +100'),
  )];
}
function betRow(prefix){
  const amounts = [20,50,100,200,500];
  return new ActionRowBuilder().addComponents(...amounts.map(a=> new ButtonBuilder().setCustomId(`${prefix}_bet_${a}`).setStyle(a>=200?ButtonStyle.Danger:ButtonStyle.Secondary).setLabel(`${a}`)));
}
function requireCasinoChannel(inter){ const name = inter.channel?.name?.toLowerCase()||''; return name.includes('casino'); }

// ========================
// Slots (unchanged visuals, tunable payouts via CONFIG)
// ========================
async function playSlots(interaction, bet){
  const userId = interaction.user.id;
  const daily = ensureDaily(userId); let balance = daily.balance;
  if (daily.granted>0) await interaction.followUp({ ephemeral:true, content:`🎁 Daily claimed: +${DAILY_CREDITS}. New balance: **${balance}**.`});
  if (bet<MIN_BET) bet=MIN_BET; if (balance<bet) return interaction.followUp({ephemeral:true, content:`❌ Need **${bet}** but have **${balance}**.`});

  // Rake → jackpot
  if (CONFIG.ROULETTE.jackpot.enabled) jackpotAdd(Math.floor(bet*CONFIG.ROULETTE.jackpot.rake_pct));

  balance = adjustBalance(userId, -bet);
  const spin=()=>[randomChoice(SLOT_SYMBOLS),randomChoice(SLOT_SYMBOLS),randomChoice(SLOT_SYMBOLS)];
  const frames=[spin(),spin(),spin()];

  const embed=hostEmbed('🎰 Slots – Spinning…',`**Bet:** ${bet} credits\n${SLOT_SYMBOLS.join(' ')}\n\n\`\`\`\n[ ? ] | [ ? ] | [ ? ]\n\`\`\``);
  const msg=await interaction.channel.send({embeds:[embed]});
  for (let i=0;i<frames.length;i++){ await sleep(650); const f=frames[i]; const e=hostEmbed('🎰 Slots – Spinning…',`**Bet:** ${bet} credits\n${SLOT_SYMBOLS.join(' ')}\n\n\`\`\`\n[ ${f[0]} ] | [ ${f[1]} ] | [ ${f[2]} ]\n\`\`\``); await msg.edit({embeds:[e]}); }

  const [a,b,c]=frames[frames.length-1];
  const P = CONFIG.SLOTS.payout;
  let mult=0;
  if (a===b && b===c) mult = (a==='💎')? P.triple_diamond : P.triple_other;
  else if (a===b || b===c || a===c) mult = (a==='7️⃣'||b==='7️⃣'||c==='7️⃣')? P.pair_with_seven : P.pair;
  const winnings = Math.floor(bet*mult); if (winnings>0) balance = adjustBalance(userId, winnings);

  const title = winnings? '🎉 Slots – Winner!' : '💔 Slots – No win';
  const flair = winnings? '✨ The reels align in your favor!' : 'The house grins… better luck next spin.';
  const resultEmbed=hostEmbed(title,`**Bet:** ${bet} • **Payout:** x${mult} → **${winnings}**\n**Balance:** ${balance}\n\n\`\`\`\n[ ${a} ] | [ ${b} ] | [ ${c} ]\n\`\`\`\n*${HOST_NAME}:* "${flair}"`);
  await sleep(500); await msg.edit({embeds:[resultEmbed]});
}

// ========================
// Roulette – real odds, configurable
// ========================
const REDS = new Set([1,3,5,7,9,12,14,16,18,19,21,23,25,27,30,32,34,36]);
function buildWheel(){
  const american = CONFIG.ROULETTE.wheel === 'american';
  const base = american ? [...Array(38).keys()] : [...Array(37).keys()]; // 0..36 (and 37 used as 00)
  const numbers = base.map(n=>n);
  // weights (bias + virtual zeros)
  const weights = numbers.map(n=>{
    const key = (n===37?'00':String(n));
    let w = 1;
    if (n===0 || n===37) w *= CONFIG.ROULETTE.bias_zero_weight;
    if (CONFIG.ROULETTE.bias_map[key]) w *= CONFIG.ROULETTE.bias_map[key];
    return w;
  });
  // virtual zeros (hidden extra tickets for 0 to raise house edge)
  for (let i=0;i<CONFIG.ROULETTE.virtual_zeros;i++) weights[0] += 1;
  const total = weights.reduce((a,b)=>a+b,0);
  const cdf = []; let acc=0; for (let i=0;i<weights.length;i++){ acc += weights[i]/total; cdf.push(acc); }
  return { numbers, cdf };
}
const WHEEL = buildWheel();
function spinWheel(){
  const r = Math.random();
  const idx = WHEEL.cdf.findIndex(x=>r<=x);
  return WHEEL.numbers[Math.max(0, idx)];
}
function isRed(n){ return REDS.has(n); }
function isBlack(n){ return n!==0 && n!==37 && !isRed(n); }

const ROULETTE_TYPES = {
  RED: { id:'RED', label:'Red', emoji:'🔴', kind:'color' },
  BLACK:{ id:'BLACK', label:'Black', emoji:'⚫', kind:'color' },
  EVEN:{ id:'EVEN', label:'Even', emoji:'🟦', kind:'evenodd' },
  ODD: { id:'ODD', label:'Odd', emoji:'🟪', kind:'evenodd' },
  D1:  { id:'D1', label:'1-12', emoji:'1️⃣', kind:'dozen', range:[1,12] },
  D2:  { id:'D2', label:'13-24', emoji:'2️⃣', kind:'dozen', range:[13,24] },
  D3:  { id:'D3', label:'25-36', emoji:'3️⃣', kind:'dozen', range:[25,36] },
  STRAIGHT: { id:'STRAIGHT', label:'Pick Number', emoji:'🎯', kind:'straight' }
};

function rouletteControls(){
  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('roulette_type_RED').setStyle(ButtonStyle.Danger).setEmoji(ROULETTE_TYPES.RED.emoji).setLabel(ROULETTE_TYPES.RED.label),
    new ButtonBuilder().setCustomId('roulette_type_BLACK').setStyle(ButtonStyle.Primary).setEmoji(ROULETTE_TYPES.BLACK.emoji).setLabel(ROULETTE_TYPES.BLACK.label),
    new ButtonBuilder().setCustomId('roulette_type_EVEN').setStyle(ButtonStyle.Secondary).setEmoji(ROULETTE_TYPES.EVEN.emoji).setLabel('Even'),
    new ButtonBuilder().setCustomId('roulette_type_ODD').setStyle(ButtonStyle.Secondary).setEmoji(ROULETTE_TYPES.ODD.emoji).setLabel('Odd'),
  );
  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('roulette_type_D1').setStyle(ButtonStyle.Secondary).setEmoji('1️⃣').setLabel('1–12'),
    new ButtonBuilder().setCustomId('roulette_type_D2').setStyle(ButtonStyle.Secondary).setEmoji('2️⃣').setLabel('13–24'),
    new ButtonBuilder().setCustomId('roulette_type_D3').setStyle(ButtonStyle.Secondary).setEmoji('3️⃣').setLabel('25–36'),
    new ButtonBuilder().setCustomId('roulette_type_STRAIGHT').setStyle(ButtonStyle.Success).setEmoji('🎯').setLabel('Pick Number'),
  );
  return [row1,row2,betRow('roulette')];
}

function numberSelect(){
  const options = [];
  const american = CONFIG.ROULETTE.wheel==='american';
  const max = american?38:37;
  for (let i=0;i<max;i++){
    const label = (i===37? '00' : String(i));
    options.push({ label, value: String(i) });
  }
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder().setCustomId('roulette_pick_number').setPlaceholder('Select a number (0–36' + (CONFIG.ROULETTE.wheel==='american'?', 00':'' ) + ')').setMinValues(1).setMaxValues(1).addOptions(options)
  );
}

// ephemeral selection memory
const rouletteState = new Map(); // userId -> { type: 'RED'|'BLACK'|..., number?:int }

async function playRoulette(interaction, bet){
  const userId = interaction.user.id; const daily = ensureDaily(userId); let balance = daily.balance;
  if (daily.granted>0) await interaction.followUp({ ephemeral:true, content:`🎁 Daily claimed: +${DAILY_CREDITS}. New balance: **${balance}**.`});
  if (bet<MIN_BET) bet=MIN_BET; if (balance<bet) return interaction.followUp({ephemeral:true, content:`❌ Need **${bet}** but have **${balance}**.`});

  // Rake → jackpot
  if (CONFIG.ROULETTE.jackpot.enabled) jackpotAdd(Math.floor(bet*CONFIG.ROULETTE.jackpot.rake_pct));

  // Deduct bet upfront
  balance = adjustBalance(userId, -bet);

  const st = rouletteState.get(userId) || { type:'RED' };
  const t = st.type;

  const wheelEmbed = new EmbedBuilder().setColor(HOST_COLOR).setTitle('🎡 Roulette – Spinning…').setDescription(`**Bet:** ${bet} on **${t}${t==='STRAIGHT' ? ' '+(st.number===37?'00':st.number) : ''}**\nJackpot: **${jackpotAmount()}**\n\nSpinning the wheel… \`\`\`\n⟲ ⟲ ⟲\n\`\`\``).setFooter({ text: `${HOST_NAME} deals the fate…` });
  const msg = await interaction.channel.send({ embeds: [wheelEmbed] });
  await sleep(1100);

  const landed = spinWheel();
  const american = CONFIG.ROULETTE.wheel==='american';
  const landedLabel = landed===37? '00' : String(landed);
  const colorText = landed===0 || landed===37 ? '🟩 GREEN' : isRed(landed) ? '🔴 RED' : '⚫ BLACK';

  // Determine win
  const P = CONFIG.ROULETTE.payouts;
  let won=false, profit=0, kind='';
  switch(t){
    case 'RED':   kind='color';   won = isRed(landed);   if (won) profit = bet*P.color; break;
    case 'BLACK': kind='color';   won = isBlack(landed); if (won) profit = bet*P.color; break;
    case 'EVEN':  kind='evenodd'; won = (landed!==0 && landed!==37 && landed%2===0); if (won) profit = bet*P.evenodd; break;
    case 'ODD':   kind='evenodd'; won = (landed!==0 && landed!==37 && landed%2===1); if (won) profit = bet*P.evenodd; break;
    case 'D1':    kind='dozen';   won = (landed>=1 && landed<=12); if (won) profit = bet*P.dozen; break;
    case 'D2':    kind='dozen';   won = (landed>=13 && landed<=24); if (won) profit = bet*P.dozen; break;
    case 'D3':    kind='dozen';   won = (landed>=25 && landed<=36); if (won) profit = bet*P.dozen; break;
    case 'STRAIGHT': kind='straight'; won = (landed === st.number); if (won) profit = bet*P.straight; break;
  }

  let jackpotWin = 0; let jackpotHit = false; let jackpotAfter = jackpotAmount();
  if (CONFIG.ROULETTE.jackpot.enabled && (landed === CONFIG.ROULETTE.jackpot.trigger_on_number)){
    // Roll for jackpot
    if (Math.random() < CONFIG.ROULETTE.jackpot.trigger_chance){
      jackpotWin = jackpotAmount();
      jackpotAfter = jackpotReset();
      jackpotHit = true;
    } else {
      const consolation = Math.floor(jackpotAmount() * CONFIG.ROULETTE.jackpot.consolation_pct);
      jackpotAfter = jackpotAdd(-consolation);
      profit += consolation; // small bonus consolation to spinner
    }
  }

  // Add back profit (stake already deducted): for straight 35× → profit = bet*35, also return stake (+bet)
  let finalBalance = adjustBalance(userId, profit + (won ? bet : 0));
  if (jackpotWin>0){ finalBalance = adjustBalance(userId, jackpotWin); }

  const title = (won||jackpotWin>0) ? '🎉 Roulette – You win!' : '💔 Roulette – House wins';
  const desc = `**Landed:** ${landedLabel} ${colorText}\n**Your bet:** ${bet} on **${t}${t==='STRAIGHT' ? ' '+(st.number===37?'00':st.number) : ''}**\n`+
               `**Profit:** ${profit}${jackpotWin>0?` (+ Jackpot **${jackpotWin}**)`:''}\n`+
               `**Balance:** ${finalBalance}\nJackpot pot: **${jackpotAfter}**`;

  const result = new EmbedBuilder().setColor(HOST_COLOR).setTitle(title).setDescription(desc + `\n\n*${HOST_NAME}:* "${(won||jackpotWin>0)?'Fortune favors the bold.':'Perhaps another spin, darling?'}"`).setFooter({ text: 'Play responsibly • Fake currency • For fun only' });
  await msg.edit({ embeds: [result] });
}

// ========================
// Interaction Routing
// ========================
client.on('interactionCreate', async (interaction)=>{
  try{
    if (interaction.isChatInputCommand()){
      if (interaction.commandName==='casino'){
        if (!requireCasinoChannel(interaction)) return interaction.reply({ephemeral:true, content:'Use this in **#casino**.'});
        const lobby = hostEmbed('💫 Welcome to Velvet\'s Casino', `Choose your game below. Minimum bet **${MIN_BET}**. Daily **${DAILY_CREDITS}** credits.\nJackpot: **${jackpotAmount()}**\n\n*${HOST_NAME}:* "Step closer, sweetheart. Reels or wheel?"`);
        return interaction.reply({ embeds:[lobby], components: lobbyComponents() });
      }
      if (interaction.commandName==='balance'){
        const { balance } = ensureDaily(interaction.user.id);
        return interaction.reply({ ephemeral:true, content:`💳 **Balance:** ${balance} | 🎰 Jackpot: ${jackpotAmount()}` });
      }
      if (interaction.commandName==='daily'){
        const row = getUser.get(interaction.user.id); const today = todayStrUTC();
        if (!row || row.last_daily!==today){ const { balance } = ensureDaily(interaction.user.id); return interaction.reply({ephemeral:true, content:`🎁 Claimed **+${DAILY_CREDITS}**. Balance: **${balance}**`}); }
        return interaction.reply({ephemeral:true, content:'You\'ve already claimed today. Come back tomorrow!'});
      }
      return;
    }

    if (interaction.isButton()){
      if (!requireCasinoChannel(interaction)) return interaction.reply({ephemeral:true, content:'Use this in **#casino**.'});

      if (interaction.customId==='casino_slots') return interaction.reply({ ephemeral:true, content:'🎰 Choose your bet:', components:[betRow('slots')] });
      if (interaction.customId==='casino_roulette') return interaction.reply({ ephemeral:true, content:'🎡 Choose your bet type, then amount.', components: rouletteControls() });
      if (interaction.customId==='casino_balance'){ const { balance } = ensureDaily(interaction.user.id); return interaction.reply({ephemeral:true, content:`💳 **Balance:** ${balance} | 🎰 Jackpot: ${jackpotAmount()}`}); }
      if (interaction.customId==='casino_daily'){
        const row = getUser.get(interaction.user.id); const today = todayStrUTC();
        if (!row || row.last_daily!==today){ const { balance } = ensureDaily(interaction.user.id); return interaction.reply({ephemeral:true, content:`🎁 Claimed **+${DAILY_CREDITS}**. Balance: **${balance}**`}); }
        return interaction.reply({ephemeral:true, content:'You\'ve already claimed today. Come back tomorrow!'});
      }

      // Bet buttons
      const slotsBet = interaction.customId.match(/^slots_bet_(\d+)$/);
      if (slotsBet){ const bet=parseInt(slotsBet[1],10); if (bet<MIN_BET) return interaction.reply({ephemeral:true, content:`Minimum bet is **${MIN_BET}**.`}); await interaction.deferReply({ephemeral:false}); return playSlots(interaction, bet); }

      const rouletteType = interaction.customId.match(/^roulette_type_(.+)$/);
      if (rouletteType){
        const t = rouletteType[1];
        rouletteState.set(interaction.user.id, { type: t });
        if (t==='STRAIGHT') return interaction.reply({ ephemeral:true, content:'🎯 Pick your number, then choose a bet.', components:[numberSelect(), betRow('roulette')] });
        return interaction.reply({ ephemeral:true, content:`Bet type set to **${t}**. Now choose your stake:`, components:[betRow('roulette')] });
      }

      const rouletteBet = interaction.customId.match(/^roulette_bet_(\d+)$/);
      if (rouletteBet){ const bet=parseInt(rouletteBet[1],10); if (bet<MIN_BET) return interaction.reply({ephemeral:true, content:`Minimum bet is **${MIN_BET}**.`}); await interaction.deferReply({ephemeral:false}); return playRoulette(interaction, bet); }

      return;
    }

    if (interaction.isStringSelectMenu()){
      if (interaction.customId==='roulette_pick_number'){
        const val = parseInt(interaction.values[0],10);
        rouletteState.set(interaction.user.id, { type:'STRAIGHT', number: val });
        return interaction.reply({ ephemeral:true, content:`🎯 Number set to **${val===37?'00':val}**. Now choose your bet:`, components:[betRow('roulette')] });
      }
    }

  }catch(err){
    console.error(err);
    if (interaction.isRepliable()) { try{ await interaction.reply({ephemeral:true, content:'Something went wrong at the tables. Try again.'}); }catch{} }
  }
});

client.once('ready', ()=> console.log(`🎲 ${client.user.tag} is online`));
registerCommands().then(()=> client.login(TOKEN));
