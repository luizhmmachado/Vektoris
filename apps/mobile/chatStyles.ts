import { StyleSheet } from 'react-native';

const colors = {
  panel: '#17191d',
  line: '#2c3038',
  text: '#f2f3f5',
  muted: '#8b929e',
  green: '#8ee6ad',
};

export const chatStyles = StyleSheet.create({
  chatHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  newChat: {
    color: colors.green,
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
    backgroundColor: '#0f1114',
  },
  sessionChipActive: {
    borderColor: colors.green,
    backgroundColor: 'rgba(142,230,173,0.12)',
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
    marginBottom: 8,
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
    backgroundColor: '#101215',
  },
  userBubble: {
    alignSelf: 'flex-end',
    backgroundColor: 'rgba(142,230,173,0.08)',
    borderColor: 'rgba(142,230,173,0.28)',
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
  toolBubble: {
    alignSelf: 'stretch',
    padding: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: colors.line,
    backgroundColor: '#0b0c0e',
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
