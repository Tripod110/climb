/* Mina. See lash.js for the rules a playbook follows. */
const RAKE = 193508101;
export default {
  id: 63, name: 'Mina',
  main: { name: 'Rake', clip: 'empty', table: 'CCitadel_Ability_VampireBat_StealLife', by20: { mean: 47.3, n: 7 } },
  points: [
    { id: 'mina-jungle', metric: 'jungle20', more: true, clip: true,
      title: 'You’re walking past your income.', ok: 'Your jungle farm',
      did: 'You leave camps standing that better Minas take.',
      why: 'Rake clears a camp and heals you while it does. Mina gets rich between fights, then turns up with the items to win them.',
      next: ['Push the wave, Rake a camp, go back to lane. Start before 9:00.', 'No fight in front of you? Go to the nearest camp, not across the map.'],
      label: 'Jungle kills by 20:00', fmt: 'n0' },
    { id: 'mina-max-rake', metric: 'maxed:' + RAKE, more: false,
      title: 'Max Rake before Love Bites.', ok: 'When you max Rake',
      did: 'You put a second point into Love Bites first.',
      why: 'Rake is what farms, heals and finishes. Two minutes earlier is two more minutes of fast camps.',
      next: ['Unlock everything, then every point into Rake until it’s maxed.'],
      label: 'Rake maxed at', fmt: 'time' },
    { id: 'mina-shoot', metric: 'hitsMid', more: true,
      title: 'Keep the gun going between Rakes.', ok: 'Your shooting',
      did: 'You land fewer bullets between abilities than better Minas.',
      why: 'Every bullet carries Love Bites spirit damage. The abilities finish what the gun started.',
      next: ['Shoot while Rake comes back, not only after it lands.'],
      label: 'Bullets landed on heroes a minute, 9:00–20:00', fmt: 'n1', unit: ' a minute' },
  ],
  fine: [
    { metric: 'deaths20', more: false, text: 'How often you die' },
  ],
};
