import type { Team } from './cricket.ts';

/** Invented teams and players: no real person appears in the demo. */
const team = (name: string, short: string, players: string[]): Team =>
  ({ name, short, players, bowlers: players.slice(5) });

export const JAI = team('Jaipur Jharokhas', 'JAI', [
  'Aarav Shekhawat', 'Kabir Rathore', 'Dev Mahecha', 'Ishaan Bhati', 'Rudra Solanki',
  'Vivaan Chauhan', 'Neel Pareek', 'Tejas Gurjar', 'Farhan Qureshi', 'Harsh Bairwa', 'Omkar Saini',
]);
export const MUM = team('Mumbai Monsoons', 'MUM', [
  'Rohan Kamat', 'Siddh Naik', 'Advait Joshi', 'Yash Pednekar', 'Arnav Desai',
  'Kunal Bhosle', 'Zaid Merchant', 'Parth Gawde', 'Nikhil Salvi', 'Imran Tamboli', 'Tanmay Koli',
]);
export const KOL = team('Kolkata Kingfishers', 'KOL', [
  'Anik Banerjee', 'Souvik Dutta', 'Ritam Ghosh', 'Arko Sengupta', 'Debjit Mondal',
  'Sayan Pal', 'Ayan Sarkar', 'Rishav Kundu', 'Taufiq Alam', 'Pritam Das', 'Joydeep Roy',
]);
export const CHE = team('Chennai Chariots', 'CHE', [
  'Karthik Raman', 'Vignesh Mani', 'Ashwath Iyer', 'Pranav Selvam', 'Surya Natarajan',
  'Gokul Anand', 'Dinesh Murali', 'Hari Subbu', 'Bala Krishnan', 'Naveen Kumaran', 'Aakash Vel',
]);

export const SEED_MATCHES = [
  { id: 'demo', title: 'Jaipur Jharokhas v Mumbai Monsoons', venue: 'Always-live demo match', mode: 'auto' as const, teams: [JAI, MUM] },
  { id: 'exhibition', title: 'Kolkata Kingfishers v Chennai Chariots', venue: 'Scored ball by ball by an admin', mode: 'manual' as const, teams: [KOL, CHE] },
];
