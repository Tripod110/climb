/* Lash. Every line here is a claim about how the hero should be played, so it needs a player to sign it off.
   `metric` is what shows you're not doing it; the point disappears once you are. */
const FLOG = 519124136;
export const GUN = [2971868509, 1282141666];   // Bullet Resist Shredder, Siphon Bullets
export default {
  id: 31, name: 'Lash',
  main: { name: 'Flog', clip: 'fight', table: 'CCitadel_Ability_Lash_Flog', by20: { mean: 41.5, n: 15 } },
  points: [
    { id: 'lash-fire-the-gun', metric: 'hitsMid', more: true, build: GUN, buildName: 'gun-build games',
      title: 'You bought a gun. Fire it.', ok: 'Your shooting',
      did: 'You build gun, then play Lash like a dive hero: Ground Strike in, leave, wait for the next one.',
      why: 'Gun items do nothing between dives. Lash with a gun wins the ten seconds after the landing.',
      next: ['After you land, stay and shoot.', 'Flog, empty the mag, Flog again.', 'Save Grapple for leaving.'],
      label: 'Bullets landed on heroes a minute, 9:00–20:00', fmt: 'n1', unit: ' a minute' },
    { id: 'lash-flog-lane', metric: 'heal9', more: true, clip: true,
      title: 'Flog is your lane. Use it.', ok: 'Your healing in lane',
      did: 'You cast Flog far less than better Lashes do.',
      why: 'Flog heals you for part of what it hits. Held back, you give away the trades Lash is built to win.',
      next: ['Flog the moment it’s up and an enemy is in front of you.', 'Trade right after it: Flog, shoot, back off while it comes back.'],
      label: 'Healed by 9:00', fmt: 'n0' },
    { id: 'lash-max-flog', metric: 'maxed:' + FLOG, more: false,
      title: 'Max Flog first.', ok: 'When you max Flog',
      did: 'You spend early points on Ground Strike before Flog is done.',
      why: 'The last Flog upgrade adds 80 damage, more healing and a wider swing. It’s the biggest jump Lash gets in lane.',
      next: ['One point in each ability, then everything into Flog until it’s maxed.'],
      label: 'Flog maxed at', fmt: 'time' },
  ],
  fine: [
    { metric: 'jungle20', more: true, text: 'Your jungle farm' }, { metric: 'deaths20', more: false, text: 'How often you die' }, { metric: 'souls20', more: true, text: 'Your farm by 20:00' },
  ],
};
