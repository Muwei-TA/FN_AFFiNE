import { Container } from '@react-email/container';
import { Text } from '@react-email/text';

import { BasicTextStyle } from './common';

export const Footer = () => (
  <Container
    style={{
      backgroundColor: '#fafafa',
      maxWidth: '450px',
      marginBottom: '32px',
      borderRadius: '0 0 16px 16px',
      padding: '24px',
    }}
  >
    <Text style={{ ...BasicTextStyle, color: '#8e8d91', textAlign: 'center' }}>
      © {new Date().getUTCFullYear()} ToEverything
    </Text>
  </Container>
);
