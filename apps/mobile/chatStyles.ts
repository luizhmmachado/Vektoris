import { StyleSheet } from 'react-native';

const colors = {
  panel: '#191d24',
  elevated: '#222831',
  line: '#343c48',
  text: '#eceef2',
  muted: '#a9b0ba',
  accent: '#bacdf8',
};

export const chatStyles = StyleSheet.create({
  chatHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  newChat: {
    color: colors.accent,
    fontSize: 12,
    fontWeight: '600',
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  deleteChat: {
    color: '#e97873',
    fontSize: 12,
    fontWeight: '600',
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  sessionStrip: {
    marginBottom: 10,
  },
  sessionStripContent: {
    gap: 8,
    paddingRight: 8,
  },
  sessionChip: {
    maxWidth: 180,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: colors.line,
    borderRadius: 999,
    backgroundColor: '#111315',
  },
  sessionChipActive: {
    borderColor: colors.accent,
    backgroundColor: 'rgba(186,205,248,0.10)',
  },
  sessionChipText: {
    color: colors.muted,
    fontSize: 11,
  },
  sessionChipTextActive: {
    color: colors.text,
  },
  transcript: {
    maxHeight: 340,
    // Shrink with the window when the keyboard opens (Android adjustResize)
    // instead of pushing the prompt row below the fold.
    flexShrink: 1,
    marginBottom: 8,
  },
  transcriptKeyboardOpen: {
    maxHeight: 110,
  },
  transcriptContent: {
    gap: 8,
    paddingVertical: 6,
  },
  bubble: {
    maxWidth: '92%',
    padding: 10,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.panel,
  },
  userBubble: {
    alignSelf: 'flex-end',
    backgroundColor: colors.elevated,
    borderColor: colors.line,
  },
  assistantBubble: {
    alignSelf: 'flex-start',
  },
  bubbleMeta: {
    color: colors.muted,
    fontSize: 9,
    marginBottom: 4,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
  },
  bubbleText: {
    color: colors.text,
    fontSize: 13,
    lineHeight: 19,
  },
  typingBubble: {
    flexShrink: 0,
  },
  typingDots: {
    color: colors.text,
    fontSize: 18,
    lineHeight: 20,
    letterSpacing: 2,
  },
  toolBubble: {
    alignSelf: 'stretch',
    padding: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.line,
    backgroundColor: '#111315',
  },
  toolLabel: {
    color: colors.muted,
    fontSize: 9,
    marginBottom: 3,
  },
  toolText: {
    color: colors.muted,
    fontSize: 10,
    lineHeight: 14,
  },
  providerLine: {
    color: colors.muted,
    fontSize: 9,
    marginBottom: 6,
  },
  sendDisabled: {
    opacity: 0.5,
  },
});
