export const inquiryReplyDomain = "ops.fromtrees.studio";
export const validEmail = (email: string) =>
  email.length <= 254 &&
  /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email) &&
  !Array.from(email).some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  });
