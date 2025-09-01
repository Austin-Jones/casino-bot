/**
 * CasinoBot – Redis edition (no SQLite)
 * Host: "Velvet"
 *
 * Uses Redis (ioredis) for:
 * - User balances & daily claims (hash per user)
 * - Progressive jackpot (string key)
 *
 * ENV:
 *   DISCORD_TOKEN, DISCORD_CLIENT_ID, DISCORD_GUILD_ID (optional)
 *   REDIS_URL = rediss://:PASSWORD@HOST:PORT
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
} from "discord.js";
import Redis from "ioredis";
import dotenv from "dotenv";
import http from "http";
import config from "./config.js";

dotenv.config();
const CONFIG = config;

// ========================
// ENV
// ========================
const TOKEN = process.env.DISCORD_TOKEN;
const CLIENT_ID = process.env.DISCORD_CLIENT_ID;
const GUILD_ID = process.env.DISCORD_GUILD_ID; // optional
const REDIS_URL = process.env.REDIS_URL;

if (!TOKEN || !CLIENT_ID) {
  console.error("Missing DISCORD_TOKEN or DISCORD_CLIENT_ID");
  process.exit(1);
}
if (!REDIS_URL) {
  console.error("Missing REDIS_URL (e.g., Upstash rediss:// URL)");
  process.exit(1);
}

// ========================
// Redis (Upstash-friendly)
// ========================
const redis = new Redis(REDIS_URL, {
  // Upstash uses TLS; ioredis auto-detects rediss://, this is just safe default
  lazyConnect: false,
});

// Keys
const kUser = (id) => `user:${id}`;          // hash { balance, last_daily }
const kJackpot = `jackpot:amount`;

// Helpers
const todayStrUTC = () => new Date().toISOString().slice(0, 10);

async function getUser(userId) {
  const data = await redis.hgetall(kUser(userId));
  return {
    user_id: userId,
    balance: Number(data.balance ?? 0),
    last_daily: data.last_daily || null,
  };
}
async function setUser(user) {
  await redis.hset(kUser(user.user_id), {
    balance: user.balance,
    last_daily: user.last_daily ?? "",
  });
}
async function adjustBalance(userId, delta) {
  const newBal = await redis.hincrby(kUser(userId), "balance", delta);
  return Number(newBal);
}
async function ensureDaily(userId) {
  const u = await getUser(userId);
  const today = todayStrUTC();
  if (u.last_daily !== today) {
    u.balance += CONFIG.DAILY_CREDITS;
    u.last_daily = today;
    await setUser(u);
    return { balance: u.balance, granted: CONFIG.DAILY_CREDITS };
  }
  return { balance: u.balance, granted: 0 };
}

// Jackpot
async function jackpotAmount() {
  const v = await redis.get(kJackpot);
  if (v == null) {
    await redis.set(kJackpot, CONFIG.ROULETTE.jackpot.seed);
    return CONFIG.ROULETTE.jackpot.seed;
  }
  return Number(v);
}
async function jackpotAdd(amount) {
  const next = await redis.incrby(kJackpot, Math.trunc(amount));
  return Number(next);
}
async function jackpotReset() {
  await redis.set(kJackpot, CONFIG.ROULETTE.jackpot.seed);
  return CONFIG.ROULETTE.jackpot.seed;
}

// Init jackpot seed if missing
await jackpotAmount();

// --- keep-alive HTTP server (for Render or similar free web tiers) ---
const PORT = process.env.PORT || 3000;
http
  .createServer((_, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("ok");
  })
  .listen(PORT, () => {
    console.log("Keep-alive server listening on port", PORT);
  });

// ========================
// Discord Client & Commands
// ========================
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
  partials: [Partials.Channel],
});

async function registerCommands() {
  const commands = [
    new SlashCommandBuilder()
      .setName("casino")
      .setDescription("Post the casino lobby in this channel."),
    new SlashCommandBuilder()
      .setName("balance")
      .setDescription("Check your chip balance."),
    new SlashCommandBuilder()
      .setName("daily")
      .setDescription(`Claim your daily ${CONFIG.DAILY_CREDITS} credits.`),
  ].map((c) => c.toJSON());

  const rest = new REST({ version: "10" }).setToken(TOKEN);
  if (GUILD_ID) {
    await rest.put(Routes.applicationGuildCommands(CLIENT_ID, GUILD_ID), {
      body: commands,
    });
  } else {
    await rest.put(Routes.applicationCommands(CLIENT_ID), { body: commands });
  }
}

// ========================
// Visual Helpers & UI
// ========================
const SLOT_SYMBOLS = CONFIG.SLOTS.symbols;
const HOST_NAME = CONFIG.HOST_NAME;
const HOST_COLOR = CONFIG.HOST_COLOR;
const MIN_BET = CONFIG.MIN_BET;
const DAILY_CREDITS = CONFIG.DAILY_CREDITS;

function randomChoice(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
function hostEmbed(title, description) {
  return new EmbedBuilder()
    .setColor(HOST_COLOR)
    .setAuthor({ name: `${HOST_NAME} • Casino Host` })
    .setTitle(title)
    .setDescription(description)
    .setFooter({
      text: "Play responsibly • Fake currency • For fun only",
    });
}
function lobbyComponents() {
  return [
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("casino_slots")
        .setStyle(ButtonStyle.Success)
        .setEmoji("🎰")
        .setLabel("Slots"),
      new ButtonBuilder()
        .setCustomId("casino_roulette")
        .setStyle(ButtonStyle.Primary)
        .setEmoji("🎡")
        .setLabel("Roulette"),
      new ButtonBuilder()
        .setCustomId("casino_balance")
        .setStyle(ButtonStyle.Secondary)
        .setEmoji("💳")
        .setLabel("Balance"),
      new ButtonBuilder()
        .setCustomId("casino_daily")
        .setStyle(ButtonStyle.Secondary)
        .setEmoji("🎁")
        .setLabel("Daily +100")
    ),
  ];
}
function betRow(prefix) {
  const amounts = [20, 50, 100, 200, 500];
  return new ActionRowBuilder().addComponents(
    ...amounts.map((a) =>
      new ButtonBuilder()
        .setCustomId(`${prefix}_bet_${a}`)
        .setStyle(a >= 200 ? ButtonStyle.Danger : ButtonStyle.Secondary)
        .setLabel(`${a}`)
    )
  );
}
function requireCasinoChannel(inter) {
  const name = inter.channel?.name?.toLowerCase() || "";
  return name.includes("casino");
}

// ========================
// Slots
// ========================
async function playSlots(interaction, bet) {
  const userId = interaction.user.id;
  const daily = await ensureDaily(userId);
  let balance = daily.balance;
  if (daily.granted > 0) {
    await interaction.followUp({
      ephemeral: true,
      content: `🎁 Daily claimed: +${DAILY_CREDITS}. New balance: **${balance}**.`,
    });
  }
  if (bet < MIN_BET) bet = MIN_BET;
  if (balance < bet)
    return interaction.followUp({
      ephemeral: true,
      content: `❌ Need **${bet}** but have **${balance}**.`,
    });

  // Rake → jackpot
  if (CONFIG.ROULETTE.jackpot.enabled) {
    await jackpotAdd(Math.floor(bet * CONFIG.ROULETTE.jackpot.rake_pct));
  }

  balance = await adjustBalance(userId, -bet);
  const spin = () => [
    randomChoice(SLOT_SYMBOLS),
    randomChoice(SLOT_SYMBOLS),
    randomChoice(SLOT_SYMBOLS),
  ];
  const frames = [spin(), spin(), spin()];

  const embed = hostEmbed(
    "🎰 Slots – Spinning…",
    `**Bet:** ${bet} credits\n${SLOT_SYMBOLS.join(
      " "
    )}\n\n\`\`\`\n[ ? ] | [ ? ] | [ ? ]\n\`\`\``
  );
  const msg = await interaction.channel.send({ embeds: [embed] });
  for (let i = 0; i < frames.length; i++) {
    await sleep(650);
    const f = frames[i];
    const e = hostEmbed(
      "🎰 Slots – Spinning…",
      `**Bet:** ${bet} credits\n${SLOT_SYMBOLS.join(
        " "
      )}\n\n\`\`\`\n[ ${f[0]} ] | [ ${f[1]} ] | [ ${f[2]} ]\n\`\`\``
    );
    await msg.edit({ embeds: [e] });
  }

  const [a, b, c] = frames[frames.length - 1];
  const P = CONFIG.SLOTS.payout;
  let mult = 0;
  if (a === b && b === c) mult = a === "💎" ? P.triple_diamond : P.triple_other;
  else if (a === b || b === c || a === c)
    mult = a === "7️⃣" || b === "7️⃣" || c === "7️⃣" ? P.pair_with_seven : P.pair;

  const winnings = Math.floor(bet * mult);
  if (winnings > 0) balance = await adjustBalance(userId, winnings);

  const title = winnings ? "🎉 Slots – Winner!" : "💔 Slots – No win";
  const flair = winnings
    ? "✨ The reels align in your favor!"
    : "The house grins… better luck next spin.";
  const resultEmbed = hostEmbed(
    title,
    `**Bet:** ${bet} • **Payout:** x${mult} → **${winnings}**\n**Balance:** ${balance}\n\n\`\`\`\n[ ${a} ] | [ ${b} ] | [ ${c} ]\n\`\`\`\n*${HOST_NAME}:* "${flair}"`
  );
  await sleep(500);
  await msg.edit({ embeds: [resultEmbed] });
}

// ========================
// Roulette – real odds
// ========================
const REDS = new Set([
  1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36,
]);

function buildWheel() {
  const american = CONFIG.ROULETTE.wheel === "american";
  const base = american ? [...Array(38).keys()] : [...Array(37).keys()]; // 0..36 (and 37 == 00)
  const numbers = base.map((n) => n);
  const weights = numbers.map((n) => {
    const key = n === 37 ? "00" : String(n);
    let w = 1;
    if (n === 0 || n === 37) w *= CONFIG.ROULETTE.bias_zero_weight;
    if (CONFIG.ROULETTE.bias_map[key]) w *= CONFIG.ROULETTE.bias_map[key];
    return w;
  });
  for (let i = 0; i < CONFIG.ROULETTE.virtual_zeros; i++) weights[0] += 1;
  const total = weights.reduce((a, b) => a + b, 0);
  const cdf = [];
  let acc = 0;
  for (let i = 0; i < weights.length; i++) {
    acc += weights[i] / total;
    cdf.push(acc);
  }
  return { numbers, cdf };
}
const WHEEL = buildWheel();
function spinWheel() {
  const r = Math.random();
  const idx = WHEEL.cdf.findIndex((x) => r <= x);
  return WHEEL.numbers[Math.max(0, idx)];
}
function isRed(n) {
  return REDS.has(n);
}
function isBlack(n) {
  return n !== 0 && n !== 37 && !isRed(n);
}

const ROULETTE_TYPES = {
  RED: { id: "RED", label: "Red", emoji: "🔴", kind: "color" },
  BLACK: { id: "BLACK", label: "Black", emoji: "⚫", kind: "color" },
  EVEN: { id: "EVEN", label: "Even", emoji: "🟦", kind: "evenodd" },
  ODD: { id: "ODD", label: "Odd", emoji: "🟪", kind: "evenodd" },
  D1: { id: "D1", label: "1-12", emoji: "1️⃣", kind: "dozen", range: [1, 12] },
  D2: {
    id: "D2",
    label: "13-24",
    emoji: "2️⃣",
    kind: "dozen",
    range: [13, 24],
  },
  D3: {
    id: "D3",
    label: "25-36",
    emoji: "3️⃣",
    kind: "dozen",
    range: [25, 36],
  },
  STRAIGHT: { id: "STRAIGHT", label: "Pick Number", emoji: "🎯", kind: "straight" },
};

function rouletteControls() {
  const row1 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("roulette_type_RED")
      .setStyle(ButtonStyle.Danger)
      .setEmoji(ROULETTE_TYPES.RED.emoji)
      .setLabel(ROULETTE_TYPES.RED.label),
    new ButtonBuilder()
      .setCustomId("roulette_type_BLACK")
      .setStyle(ButtonStyle.Primary)
      .setEmoji(ROULETTE_TYPES.BLACK.emoji)
      .setLabel(ROULETTE_TYPES.BLACK.label),
    new ButtonBuilder()
      .setCustomId("roulette_type_EVEN")
      .setStyle(ButtonStyle.Secondary)
      .setEmoji(ROULETTE_TYPES.EVEN.emoji)
      .setLabel("Even"),
    new ButtonBuilder()
      .setCustomId("roulette_type_ODD")
      .setStyle(ButtonStyle.Secondary)
      .setEmoji(ROULETTE_TYPES.ODD.emoji)
      .setLabel("Odd")
  );
  const row2 = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("roulette_type_D1")
      .setStyle(ButtonStyle.Secondary)
      .setEmoji("1️⃣")
      .setLabel("1–12"),
    new ButtonBuilder()
      .setCustomId("roulette_type_D2")
      .setStyle(ButtonStyle.Secondary)
      .setEmoji("2️⃣")
      .setLabel("13–24"),
    new ButtonBuilder()
      .setCustomId("roulette_type_D3")
      .setStyle(ButtonStyle.Secondary)
      .setEmoji("3️⃣")
      .setLabel("25–36"),
    new ButtonBuilder()
      .setCustomId("roulette_type_STRAIGHT")
      .setStyle(ButtonStyle.Success)
      .setEmoji("🎯")
      .setLabel("Pick Number")
  );
  return [row1, row2, betRow("roulette")];
}

function numberSelect() {
  const options = [];
  const american = CONFIG.ROULETTE.wheel === "american";
  const max = american ? 38 : 37;
  for (let i = 0; i < max; i++) {
    const label = i === 37 ? "00" : String(i);
    options.push({ label, value: String(i) });
  }
  return new ActionRowBuilder().addComponents(
    new StringSelectMenuBuilder()
      .setCustomId("roulette_pick_number")
      .setPlaceholder(
        "Select a number (0–36" + (CONFIG.ROULETTE.wheel === "american" ? ", 00" : "") + ")"
      )
      .setMinValues(1)
      .setMaxValues(1)
      .addOptions(options)
  );
}

// ephemeral selection memory (per-user)
const rouletteState = new Map(); // userId -> { type, number? }

async function playRoulette(interaction, bet) {
  const userId = interaction.user.id;
  const daily = await ensureDaily(userId);
  let balance = daily.balance;
  if (daily.granted > 0) {
    await interaction.followUp({
      ephemeral: true,
      content: `🎁 Daily claimed: +${DAILY_CREDITS}. New balance: **${balance}**.`,
    });
  }
  if (bet < MIN_BET) bet = MIN_BET;
  if (balance < bet)
    return interaction.followUp({
      ephemeral: true,
      content: `❌ Need **${bet}** but have **${balance}**.`,
    });

  // Rake → jackpot
  if (CONFIG.ROULETTE.jackpot.enabled) {
    await jackpotAdd(Math.floor(bet * CONFIG.ROULETTE.jackpot.rake_pct));
  }

  // Deduct bet upfront
  balance = await adjustBalance(userId, -bet);

  const st = rouletteState.get(userId) || { type: "RED" };
  const t = st.type;

  const wheelEmbed = new EmbedBuilder()
    .setColor(HOST_COLOR)
    .setTitle("🎡 Roulette – Spinning…")
    .setDescription(
      `**Bet:** ${bet} on **${t}${
        t === "STRAIGHT" ? " " + (st.number === 37 ? "00" : st.number) : ""
      }**\nJackpot: **${await jackpotAmount()}**\n\nSpinning the wheel… \`\`\`\n⟲ ⟲ ⟲\n\`\`\``
    )
    .setFooter({ text: `${HOST_NAME} deals the fate…` });
  const msg = await interaction.channel.send({ embeds: [wheelEmbed] });
  await sleep(1100);

  const landed = spinWheel();
  const landedLabel = landed === 37 ? "00" : String(landed);
  const colorText =
    landed === 0 || landed === 37 ? "🟩 GREEN" : isRed(landed) ? "🔴 RED" : "⚫ BLACK";

  // Determine win
  const P = CONFIG.ROULETTE.payouts;
  let won = false,
    profit = 0;
  switch (t) {
    case "RED":
      won = isRed(landed);
      if (won) profit = bet * P.color;
      break;
    case "BLACK":
      won = isBlack(landed);
      if (won) profit = bet * P.color;
      break;
    case "EVEN":
      won = landed !== 0 && landed !== 37 && landed % 2 === 0;
      if (won) profit = bet * P.evenodd;
      break;
    case "ODD":
      won = landed !== 0 && landed !== 37 && landed % 2 === 1;
      if (won) profit = bet * P.evenodd;
      break;
    case "D1":
      won = landed >= 1 && landed <= 12;
      if (won) profit = bet * P.dozen;
      break;
    case "D2":
      won = landed >= 13 && landed <= 24;
      if (won) profit = bet * P.dozen;
      break;
    case "D3":
      won = landed >= 25 && landed <= 36;
      if (won) profit = bet * P.dozen;
      break;
    case "STRAIGHT":
      won = landed === st.number;
      if (won) profit = bet * P.straight;
      break;
  }

  // Jackpot handling
  let jackpotWin = 0;
  let jackpotAfter = await jackpotAmount();
  if (
    CONFIG.ROULETTE.jackpot.enabled &&
    landed === CONFIG.ROULETTE.jackpot.trigger_on_number
  ) {
    if (Math.random() < CONFIG.ROULETTE.jackpot.trigger_chance) {
      jackpotWin = await jackpotAmount();
      jackpotAfter = await jackpotReset();
    } else {
      const consolation = Math.floor(
        (await jackpotAmount()) * CONFIG.ROULETTE.jackpot.consolation_pct
      );
      jackpotAfter = await jackpotAdd(-consolation);
      profit += consolation; // consolation bonus to spinner
    }
  }

  // Return stake for wins + add profit
  let finalBalance = await adjustBalance(userId, profit + (won ? bet : 0));
  if (jackpotWin > 0) {
    finalBalance = await adjustBalance(userId, jackpotWin);
  }

  const title = won || jackpotWin > 0 ? "🎉 Roulette – You win!" : "💔 Roulette – House wins";
  const desc =
    `**Landed:** ${landedLabel} ${colorText}\n` +
    `**Your bet:** ${bet} on **${t}${
      t === "STRAIGHT" ? " " + (st.number === 37 ? "00" : st.number) : ""
    }**\n` +
    `**Profit:** ${profit}${jackpotWin > 0 ? ` (+ Jackpot **${jackpotWin}**)` : ""}\n` +
    `**Balance:** ${finalBalance}\nJackpot pot: **${jackpotAfter}**`;

  const result = new EmbedBuilder()
    .setColor(HOST_COLOR)
    .setTitle(title)
    .setDescription(
      desc + `\n\n*${HOST_NAME}:* "${won || jackpotWin > 0 ? "Fortune favors the bold." : "Perhaps another spin, darling?"}"`
    )
    .setFooter({ text: "Play responsibly • Fake currency • For fun only" });
  await msg.edit({ embeds: [result] });
}

// ========================
// Interaction Routing
// ========================
client.on("interactionCreate", async (interaction) => {
  try {
    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === "casino") {
        if (!requireCasinoChannel(interaction))
          return interaction.reply({ ephemeral: true, content: "Use this in **#casino**." });
        const lobby = hostEmbed(
          "💫 Welcome to Velvet's Casino",
          `Choose your game below. Minimum bet **${MIN_BET}**. Daily **${DAILY_CREDITS}** credits.\n` +
            `Jackpot: **${await jackpotAmount()}**\n\n` +
            `*${HOST_NAME}:* "Step closer, sweetheart. Reels or wheel?"`
        );
        return interaction.reply({ embeds: [lobby], components: lobbyComponents() });
      }
      if (interaction.commandName === "balance") {
        const { balance } = await ensureDaily(interaction.user.id); // auto-claim if new day
        return interaction.reply({
          ephemeral: true,
          content: `💳 **Balance:** ${balance} | 🎰 Jackpot: ${await jackpotAmount()}`,
        });
      }
      if (interaction.commandName === "daily") {
        const u = await getUser(interaction.user.id);
        const today = todayStrUTC();
        if (!u.last_daily || u.last_daily !== today) {
          const { balance } = await ensureDaily(interaction.user.id);
          return interaction.reply({
            ephemeral: true,
            content: `🎁 Claimed **+${DAILY_CREDITS}**. Balance: **${balance}**`,
          });
        }
        return interaction.reply({
          ephemeral: true,
          content: "You've already claimed today. Come back tomorrow!",
        });
      }
      return;
    }

    if (interaction.isButton()) {
      if (!requireCasinoChannel(interaction))
        return interaction.reply({ ephemeral: true, content: "Use this in **#casino**." });

      if (interaction.customId === "casino_slots")
        return interaction.reply({
          ephemeral: true,
          content: "🎰 Choose your bet:",
          components: [betRow("slots")],
        });
      if (interaction.customId === "casino_roulette")
        return interaction.reply({
          ephemeral: true,
          content: "🎡 Choose your bet type, then amount.",
          components: rouletteControls(),
        });
      if (interaction.customId === "casino_balance") {
        const { balance } = await ensureDaily(interaction.user.id);
        return interaction.reply({
          ephemeral: true,
          content: `💳 **Balance:** ${balance} | 🎰 Jackpot: ${await jackpotAmount()}`,
        });
      }
      if (interaction.customId === "casino_daily") {
        const u = await getUser(interaction.user.id);
        const today = todayStrUTC();
        if (!u.last_daily || u.last_daily !== today) {
          const { balance } = await ensureDaily(interaction.user.id);
          return interaction.reply({
            ephemeral: true,
            content: `🎁 Claimed **+${DAILY_CREDITS}**. Balance: **${balance}**`,
          });
        }
        return interaction.reply({
          ephemeral: true,
          content: "You've already claimed today. Come back tomorrow!",
        });
      }

      // Bet buttons
      const slotsBet = interaction.customId.match(/^slots_bet_(\d+)$/);
      if (slotsBet) {
        const bet = parseInt(slotsBet[1], 10);
        if (bet < MIN_BET)
          return interaction.reply({
            ephemeral: true,
            content: `Minimum bet is **${MIN_BET}**.`,
          });
        await interaction.deferReply({ ephemeral: false });
        return playSlots(interaction, bet);
      }

      const rouletteType = interaction.customId.match(/^roulette_type_(.+)$/);
      if (rouletteType) {
        const t = rouletteType[1];
        rouletteState.set(interaction.user.id, { type: t });
        if (t === "STRAIGHT")
          return interaction.reply({
            ephemeral: true,
            content: "🎯 Pick your number, then choose a bet.",
            components: [numberSelect(), betRow("roulette")],
          });
        return interaction.reply({
          ephemeral: true,
          content: `Bet type set to **${t}**. Now choose your stake:`,
          components: [betRow("roulette")],
        });
      }

      const rouletteBet = interaction.customId.match(/^roulette_bet_(\d+)$/);
      if (rouletteBet) {
        const bet = parseInt(rouletteBet[1], 10);
        if (bet < MIN_BET)
          return interaction.reply({
            ephemeral: true,
            content: `Minimum bet is **${MIN_BET}**.`,
          });
        await interaction.deferReply({ ephemeral: false });
        return playRoulette(interaction, bet);
      }

      return;
    }

    if (interaction.isStringSelectMenu()) {
      if (interaction.customId === "roulette_pick_number") {
        const val = parseInt(interaction.values[0], 10);
        rouletteState.set(interaction.user.id, { type: "STRAIGHT", number: val });
        return interaction.reply({
          ephemeral: true,
          content: `🎯 Number set to **${val === 37 ? "00" : val}**. Now choose your bet:`,
          components: [betRow("roulette")],
        });
      }
    }
  } catch (err) {
    console.error(err);
    if (interaction.isRepliable()) {
      try {
        await interaction.reply({
          ephemeral: true,
          content: "Something went wrong at the tables. Try again.",
        });
      } catch {}
    }
  }
});

client.once("ready", () => console.log(`🎲 ${client.user.tag} is online`));
await registerCommands();
await client.login(TOKEN);
