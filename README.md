# 🎲 Velvet Casino Bot

A stylish Discord casino bot hosted by **Velvet**, your anime casino host.  
Features **Slots**, **Roulette with real odds (35× straight bets)**, and a **progressive jackpot** funded by every spin.  

---

## ✨ Features
- 🎰 **Slots** with animated emoji reels  
- 🎡 **Roulette**:
  - Red/Black, Even/Odd (1:1)
  - Dozens (2:1)
  - Straight (Pick a number, 35:1)  
- 💰 **Progressive Jackpot**:
  - 2% of every bet feeds the pot  
  - Pot can trigger on **0** (configurable)  
  - Consolation bonus if the jackpot doesn’t pay  
- 💳 **Economy system**:
  - +100 credits daily (`/daily`)  
  - Minimum bet: 20 credits  
  - Persistent balances stored in SQLite  
- 👩‍🎤 **Host personality** – Velvet comments on your wins & losses  

---

## 🚀 Setup

### 1. Clone & install
```bash
git clone https://github.com/yourname/velvet-casino.git
cd velvet-casino
npm install
```

### 2. Configure environment
Create a .env file:
```bash
DISCORD_TOKEN=your_bot_token
DISCORD_CLIENT_ID=your_app_client_id
DISCORD_GUILD_ID=your_guild_id   # optional (faster command registration)
```
### 3. Run locally
```bash
node bot.js
```
If successful, you’ll see:
```bash
🎲 VelvetCasinoBot#1234 is online

```
## 📖 Commands
```bash
/casino → opens the casino lobby in #casino channel
```
```bash
/daily → claim your +100 credits
```
```bash
/balance → check your chips + jackpot pot
```
## 🛠️ Configuration

All odds & payouts are in config.js.
```bash
ROULETTE: {
  wheel: 'european', // or 'american'
  payouts: { straight: 35, color: 1, evenodd: 1, dozen: 2 },
  jackpot: {
    enabled: true,
    rake_pct: 0.02,       // 2% of every bet goes into the pot
    seed: 1000,           // starting jackpot amount
    trigger_on_number: 0, // default: 0
    trigger_chance: 0.08, // 8% chance to hit jackpot
    consolation_pct: 0.05 // 5% consolation payout if not won
  }
}
```
## ☁️ Deployment
Railway (easy)
1. Push repo to GitHub
2. From Railway → New Project → Deploy from Repo
3. Add .env vars in the Railway dashboard
4. Start service as a Worker

Oracle Cloud (always free)
1. Spin up an Always Free Arm VM, install Node, run with pm2. 
2. SSH into instance and install node :
```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs sqlite3
npm i -g pm2
```
3. Clone Repo, git clone https://github.com/Austin-Jones/casino-bot && cd it
4. Install deps: npm ci
5. Add .env file with configs above
6. Start bot: pm2 start bot.js --name velvet-casino
7. (optional) Run bot on start up: pm2 save && pm2 startup