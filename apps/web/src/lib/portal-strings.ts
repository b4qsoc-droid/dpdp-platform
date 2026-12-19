/**
 * Every visible string of the public privacy centre (/p/...), in one module, so a translation can
 * replace this file's values without touching the pages (multi-language is M35, owned by D1; this is
 * English only). Functions are used where a value is inserted into a sentence.
 */
export const S = {
  skipToContent: 'Skip to content',
  navLabel: 'Privacy centre',
  navNotices: 'Notices',
  navConsent: 'Manage my consent',
  navRequest: 'Make a request',
  navGrievance: 'Raise a grievance',

  home: {
    contactTitle: 'Privacy contact',
    contactNone: 'This organisation has not published a privacy contact.',
    noticesTitle: 'Our privacy notices',
    noticesNone: 'No notice is published yet.',
    noticeMeta: (locale: string, version: number) => `Language ${locale}, version ${version}`,
    actionsTitle: 'What would you like to do?',
    consentCard: 'See the purposes you agreed to and withdraw consent.',
    requestCard:
      'Ask to access, correct, complete, update or erase your personal data, or name a nominee.',
    grievanceCard: 'Tell us about a problem with how your data is handled.',
    grievanceSla: (days: number) => `We respond to grievances within ${days} days.`,
    verifyNote: 'We email you a 6-digit code first, to make sure the request is yours.',
  },

  notice: {
    published: (date: string) => `Published ${date}`,
    back: 'Back to the privacy centre',
    purposesListed: 'Purposes this notice covers',
  },

  verify: {
    title: 'Verify your email address',
    purposeLabel: 'What do you want to do?',
    purposes: {
      manage_consent: 'Manage my consent',
      privacy_request: 'Make or follow a request',
      grievance: 'Raise or follow a grievance',
    },
    emailLabel: 'Your email address',
    emailHint: 'We send a 6-digit code to this address. We do not use it for anything else.',
    send: 'Send me a code',
    sending: 'Sending…',
    sentGeneric: (minutes: number) =>
      `If this address can receive email, a 6-digit code is on its way. It expires in ${minutes} minutes.`,
    codeLabel: 'The 6-digit code',
    codeHint: 'Check your spam folder too. Each code can be tried 5 times.',
    confirm: 'Verify',
    confirming: 'Checking…',
    expiresAt: (time: string) => `This code expires at ${time}.`,
    expired: 'This code has expired. Ask for a new one.',
    attempts: (used: number, max: number) => `Attempts used on this page: ${used} of ${max}.`,
    noAttemptsLeft: 'No attempts left for this code. Ask for a new one.',
    badCode: 'That code is not right, or it has expired.',
    newCode: 'Send a new code',
    phoneNote: 'Verification is by email only.',
    unavailable: 'The code could not be sent. Try again later.',
    rateLimited: 'Too many attempts. Wait a few minutes and try again.',
    generic: 'Something went wrong. Try again.',
  },

  me: {
    title: 'My information',
    sessionNote: 'Signed in for 30 minutes after you verify. Close this tab when you are done.',
    tabs: {
      consents: 'My consents',
      requests: 'My requests',
      grievances: 'My grievances',
    },
    needVerify: (what: string) => `To see ${what}, verify your email first.`,
    verifyLink: 'Verify my email',
    sessionEnded: 'Your session has ended. Verify your email again.',
    loading: 'Loading…',
    failed: 'This could not be loaded. Reload the page.',
    wrongPurpose: 'You verified for something else. Verify again for this.',

    consentsEmpty: 'You have not given or withdrawn consent for any purpose here.',
    consentDecision: { GRANTED: 'Granted', DECLINED: 'Declined', WITHDRAWN: 'Withdrawn' } as Record<
      string,
      string
    >,
    consentWhen: (date: string) => `Last changed ${date}`,
    withdraw: 'Withdraw consent',
    withdrawConfirm: (name: string) =>
      `Withdraw your consent for “${name}”? Processing for this purpose must stop.`,
    withdrawYes: 'Yes, withdraw',
    cancel: 'Cancel',
    withdrawn: (name: string, receipt: string) =>
      `Consent for “${name}” is withdrawn. Receipt: ${receipt}`,

    requestsTitle: 'Make a request',
    requestType: 'What do you need?',
    requestTypes: {
      ACCESS: 'Access my data',
      CORRECTION: 'Correct my data',
      COMPLETION: 'Complete my data',
      UPDATING: 'Update my data',
      ERASURE: 'Erase my data',
      NOMINATION: 'Nominate someone to act for me',
    } as Record<string, string>,
    requestDetails: 'Details',
    requestDetailsHint: 'Say what you want. Do not send ID numbers or passwords here.',
    nomineeName: 'Nominee’s name',
    nomineeContact: 'Nominee’s email or phone',
    nomineeRelationship: 'Relationship (optional)',
    submitRequest: 'Send request',
    requestSent: (reference: string) => `Request sent. Your reference is ${reference}.`,
    requestsList: 'Your requests',
    requestsEmpty: 'You have not made a request.',
    due: (date: string) => `Response due ${date}`,
    noDeadline: 'No response date has been set by the organisation.',
    received: (date: string) => `Received ${date}`,
    responses: 'Responses',
    noResponses: 'No response yet.',
    statuses: {
      RECEIVED: 'Received',
      IDENTITY_PENDING: 'Checking identity',
      VERIFIED: 'Identity verified',
      ASSIGNED: 'With a team member',
      IN_PROGRESS: 'In progress',
      ACTION_APPROVED: 'Decision made',
      REFUSED: 'Declined',
      RESPONDED: 'Answered',
      CLOSED: 'Closed',
      RESOLVED: 'Resolved',
      ESCALATED: 'Escalated',
    } as Record<string, string>,
    view: 'View',
    hide: 'Hide',

    nominationsTitle: 'My nominee',
    nominationsEmpty: 'You have not named a nominee.',
    nomineeLine: (name: string, contact: string) => `${name} (${contact})`,
    nominationStatus: { ACTIVE: 'Active', REVOKED: 'Revoked', INVOKED: 'In use' } as Record<
      string,
      string
    >,
    revoke: 'Revoke nomination',
    revokeConfirm: 'Revoke this nomination? Your nominee will no longer be able to act for you.',
    revokeYes: 'Yes, revoke',
    revoked: 'Nomination revoked.',

    grievancesTitle: 'Raise a grievance',
    grievanceCategory: 'What is it about?',
    grievanceCategories: {
      NOTICE: 'A notice',
      CONSENT: 'Consent',
      RIGHTS_REQUEST: 'A rights request',
      DATA_ACCURACY: 'Accuracy of my data',
      SECURITY: 'Security of my data',
      OTHER: 'Something else',
    } as Record<string, string>,
    grievanceDescription: 'Describe the problem',
    grievanceRelated: 'Related request (optional)',
    grievanceRelatedNone: 'None',
    submitGrievance: 'Send grievance',
    grievanceSent: (reference: string, due: string) =>
      `Grievance sent. Your reference is ${reference}. We will respond by ${due}.`,
    grievancesList: 'Your grievances',
    grievancesEmpty: 'You have not raised a grievance.',
    grievanceDue: (date: string) => `Response due by ${date}`,
    sending: 'Sending…',
    errorGeneric: 'This could not be done. Check what you entered and try again.',
  },

  notFoundTitle: 'Page not found',
  notFoundBody: 'This privacy centre does not exist or is not published.',
} as const;
