// Ridhi Apps Supabase project (the ERP's database). The publishable key is made for browsers: it can only call the flowdesk
// functions, and every function needs a signed-in person's token. The tables themselves are closed to it.
window.SUPABASE = {
  url: "https://xkpktnsdmpkwaingvdbd.supabase.co",
  key: "sb_publishable_niq2DDjeCaqJl3_ccv0vtQ_BS8bqQ2Q"
};
// Roles offered on the People screen. They must exist in flowdesk.roles (what each role may do is set there).
window.ROLES = ["admin", "member", "viewer"];
// Optional per-workspace hints: the starting team names (so the board has names before anyone is added) and the in-app admin name.
// WHO CAN LOG IN and with which role is NOT here: it is in the database (People screen).
window.WORKSPACES = [
  {id:"ridhi-production", admin:"pooja pareek", team:["Srikant Jha","Palak Jha","yuvraj singh","Mohit jain","abhishek gupta","pooja pareek","vansh tiwari","Vishesh Gyanchandani"]},
  {id:"ridhi-staging", admin:"pooja pareek", team:["Srikant Jha","Palak Jha","yuvraj singh","Mohit jain","abhishek gupta","pooja pareek","vansh tiwari","Vishesh Gyanchandani"]},
  {id:"cpc-production", admin:"CPC Admin", team:["CPC Admin","CPC Person 2"]},
  {id:"cpc-staging", admin:"CPC Admin", team:["CPC Admin","CPC Person 2"]}
];
