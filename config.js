const congif = {
  HOST_NAME: 'Velvet',
  HOST_COLOR: 0xD81B60,
  DAILY_CREDITS: 100,
  MIN_BET: 20,
  // Slots payout tuning
  SLOTS: {
    symbols: ['💎','7️⃣','🍒','🍋','🔔','⭐','🍀'],
    payout: {
      triple_diamond: 10, // 10x
      triple_other: 5,
      pair_with_seven: 3,
      pair: 2,
    }
  },
  // Roulette tuning
  ROULETTE: {
    wheel: 'american', // 'european' (0..36) or 'american' (0..36 plus 37 representing 00)
    virtual_zeros: 0, // add hidden zeros to increase house edge (easy odds tweak)
    bias_zero_weight: 1, // weight for 0 (increase for bias)
    bias_map: {}, // e.g., { '17': 2, '0': 1.5 }
    payouts: {
      straight: 35, // 35:1 profit (so returned = bet * 36; we already deduct stake)
      color: 1,     // 1:1
      evenodd: 1,   // 1:1
      dozen: 2,     // 2:1
    },
    jackpot: {
      enabled: true,
      rake_pct: 0.02,       // 2% of every bet goes to jackpot
      seed: 10000,           // starting jackpot amount
      trigger_on_number: 0, // if the ball lands on this number, a jackpot roll happens
      trigger_chance: 0.08, // 8% chance to pay out when trigger number hits
      consolation_pct: 0.05 // if not won, 5% of pot paid as consolation to spinner
    }
  }
};

export default congif;